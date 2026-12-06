# DataStudio — Project Audit

> Audit date: 2026-09-24 · Node v24.18.0 · Scope: full codebase vs. docs (`COMPLETION_STATUS.md`, `POWERBI_REQUIREMENTS.md`), security review, test run.

---

## 1. Executive summary

The project has moved well past what `COMPLETION_STATUS.md` (dated 2026-07-19) records: bookmarks/presentation, streaming sources (WS/SSE), client-side publish, Google auth (prototype), RLS (client-side), collab (prototype) and a DuckDB engine stub have all landed since that audit. Tests pass, syntax is clean, and the SEC-1 server hardening is real.

However, the audit found **one high-severity security issue** (AI API keys leak into share/publish URLs, directly contradicting the vault's "never leaks into URL hash" claim; **fixed 2026-09-24 — see section 8**), two medium XSS/state-integrity issues in the new auth/collab code, and a batch of low-severity hygiene items (stale service-worker cache list, dead code, duplicate CDN loads, unsupported `.pbix` claims).

**Verified working**
- `node test/runner.js` → **8/8 PASS** (DataManager, RLS, MeasureEvaluator, TransformEngine).
- `node --check` passes for all 18 `scripts/*.js` + `sw.js`.
- `server.js` SEC-1 hardening confirmed: loopback-only bind, `..`/null-byte traversal block, resolved-path root confinement, restricted CORS, `Cache-Control: no-cache`.

---

## 2. Findings

### 🔴 HIGH-1 — AI API key leaks into share & publish URLs
- `scripts/persistence.js:139` — `encodeShare()` includes `settings: state.settings` in the payload.
- `scripts/app.js:1693` — the Settings modal writes the plaintext AI key into `state.settings.aiApiKey`.
- `scripts/app.js:229` (Share) and `scripts/app.js:276` (Publish) then embed the whole payload — key included — in the URL hash (`#dash=…`).
- Impact: anyone who receives a share/publish link (or any browser history/proxy log that captures the URL) gets the user's Gemini/OpenAI key. This **contradicts** the claim in `COMPLETION_STATUS.md` (SEC-6: "Does NOT leak into URL share hash") and the Settings hint "Stored only in your browser's localStorage".
- Fix: whitelist shareable fields in `encodeShare` (omit `settings.aiApiKey`, or store the key solely in the vault and never in `state.settings`).
- **FIXED (2026-09-24):** `persistence.js` now routes share/publish/export payloads through `_buildSharePayload()` → `_sanitizeShareableSettings()`, which drops any settings key matching key/token/secret/password/credential/auth (fail-closed denylist). Re-verified that `DataManager.serialise()` never includes auth headers, so sources were already clean; regression tests added to `test/runner.js` (suite now 14/14).

### 🟡 MED-1 — Unescaped user data injected via innerHTML in auth UI
- `scripts/auth.js:_updateUI()` — `u.name`, `u.email`, `u.picture` are interpolated raw into `innerHTML` (avatar, dropdown header). A tampered token payload or demo sign-in name containing HTML executes script (stored/persistent within the session). Low likelihood (self-XSS) but trivial to fix: escape or use `textContent` / create elements.

### 🟡 MED-2 — Collab `STATE_SYNC` blindly replaces app state
- `scripts/collab.js:handleMessage` — any `STATE_SYNC` broadcast from another tab (or a future WS peer) overwrites `App.state` wholesale with no schema validation or sender authorization.
- The WS transport (`ws://host/ws/collab`) has **no server-side counterpart** in `server.js` — connections fail silently; the feature only works across tabs today.
- Logic bug: the self-message guard compares `senderId` to `'anonymous'` when logged out, so *all* anonymous peers are treated as self and their widget moves are ignored.

### 🟡 MED-3 — Client-side "publish lock" and RLS are bypassable by design
- `scripts/app.js:_loadFromShareHash` gates published reports with a `prompt()` + client-side passphrase check (`SecretsVault`); the lock material is embedded in the share payload itself. Documented as obfuscation (`COMPLETION_STATUS` SEC-3 🟡) — fine, but should be surfaced in the publish modal text too.
- `scripts/rls.js` roles live in localStorage and anyone can call `RLSManager.setActiveRole(null)` in the console. Same caveat: it's a view-protection prototype, not security. It's wired into `data.js:193` (good) and tested.

### 🟢 LOW findings
| ID | Finding | Evidence |
|----|---------|----------|
| LOW-1 | Log injection + PII in server logs: `/api/log` and `/api/auth/google` write client-controlled strings (may contain `\n`) and emails verbatim into daily logs | `server.js` writeLog paths |
| LOW-2 | `sw.js` cache list is stale — missing `auth.js`, `rls.js`, `collab.js`, `duckdb-engine.js`, `filter-edit-patch.js`; offline PWA breaks those modules. `CACHE_NAME` not bumped since additions | `sw.js` ASSETS |
| LOW-3 | Dead code: `duckdb-engine.js` is loaded in `index.html:1065` but **never called** anywhere; `filter-edit-patch.js` is not referenced in `index.html` at all and is redundant (`App.openFilterModal` already defined in `app.js:1211`) | grep evidence |
| LOW-4 | `sql.js` CDN script loaded twice (head + bottom of body) | `index.html` |
| LOW-5 | `.pbix` advertised (manifest `file_handlers`, import dialog accept list) but PBIX is not implemented — misleading | `manifest.json`, `index.html` |
| LOW-6 | No `package.json`; test runner only via `node test/runner.js`; no lint/typecheck tooling | repo root |

---

## 3. Documentation drift (COMPLETION_STATUS.md is stale)

> **Update 2026-09-24:** `COMPLETION_STATUS.md` has since been refreshed to match this section and the current code (streaming, publish, RLS, auth, bookmarks all reflected; overall completion restated as ~80%). The table below is retained as the original audit record.

The 2026-07-19 status map no longer matches the code:

| Item | Doc says | Actual |
|------|----------|--------|
| VIZ-6 Bookmarks & presentation | 🟡 "not wired to app.js" | ✅ Wired — `App._bindBookmarks` / `_bindPresentation` (`app.js:1415-1416`, TODO.md completed) |
| CONN-4 Streaming | ❌ | 🟡 Implemented — Streaming tab, WS/SSE with buffer (`#tab-stream`, `_bindStreamSource`) |
| SHARE-2 Publish | ❌ | 🟡 Client-side publish via packaged share URL (`publishDashboard`, `app.js:268`) |
| SEC-2 RLS | ❌ | 🟡 Client-side RLS roles with tested row filtering (`rls.js`, `data.js:193`) |
| SEC-3 / PLAT-3 Auth | ❌/🟡 | 🟡 Google OAuth (GIS + token flow) + demo sign-in, session in localStorage (`auth.js`) |
| SEC-6 vault claim | "does not leak into URL hash" | ❌ False for AI key (see HIGH-1) |

Net effect: overall completion is somewhat **higher** than the stated ~70-75%, but the multi-user/server items (real backend, co-editing, scheduled refresh, embed SDK) remain genuinely not started.

---

## 4. Recommended actions (prioritized)

1. **Now:** strip `aiApiKey` (and consider `chat`) from `encodeShare` payloads; move AI keys to the Secrets Vault exclusively.
2. **Now:** escape user fields in `auth.js` `_updateUI`; validate `STATE_SYNC` shape in `collab.js` and fix the `'anonymous'` sender guard.
3. **This phase:** refresh `COMPLETION_STATUS.md` to today's reality; add the "prototype/bypassable" caveat to the RLS and publish-lock UIs.
4. **Hygiene:** update `sw.js` ASSETS + bump cache version; delete `filter-edit-patch.js`; either wire DuckDB into large-source aggregation or remove it; drop the duplicate `sql.js` tag and the `.pbix` claims.
5. **Platform:** the biggest open gap remains a real backend (multi-user persistence, verified auth — the current `/api/auth/google` endpoint accepts and logs anything without verifying the Google ID token).

---

## 5. Test & verification log (2026-09-24)

```
node test/runner.js        → 8 passed, 0 failed
node --check scripts/*.js  → all OK (18 files)
node --check sw.js         → OK
```

---

## 6. Remediation log (2026-09-24)

Hygiene findings LOW-2..LOW-5 fixed in this pass:

- **LOW-2 (stale SW cache):** `sw.js` ASSETS now includes `auth.js`, `rls.js`, `collab.js`; `CACHE_NAME` bumped `v1 → v2` so existing installs re-cache.
- **LOW-3 (dead code):** deleted `scripts/duckdb-engine.js` (loaded but never called — wire DuckDB into large-source aggregation if this capability is wanted again) and `scripts/filter-edit-patch.js` (redundant: `App.openFilterModal` already defined in `app.js`); removed the `duckdb-engine.js` `<script>` tag from `index.html`.
- **LOW-4 (duplicate CDN load):** removed the second `sql.js` `<script>` tag from the bottom of `index.html`; the head load remains.
- **LOW-5 (unsupported `.pbix` claims):** removed `.pbix` from the manifest `file_handlers` accept list and the import dialog's accept attribute; updated the `.dsbi / .pbix` comment in `app.js` `_initPWA`.

Re-verified after cleanup: manifest parses as JSON, `sw.js` + `app.js` syntax OK, tests 8/8 pass, no code references to `pbix` / `duckdb` / `filter-edit-patch` remain.

Still open (unchanged by this pass): **MED-3** (RLS / publish-lock client-side caveats), **LOW-1** (log injection), **LOW-6** (no `package.json`), and the doc drift in section 3. (HIGH-1 fixed later the same day — see section 8.)

---

## 7. Remediation log — medium findings (2026-09-24)

Findings **MED-1** and **MED-2** fixed in this pass:

- **MED-1 (auth XSS):** added `AuthManager._escapeHtml()` and applied it to `name`, `email`, and `picture` before every `innerHTML` interpolation in `_updateUI()`; the avatar-initials fallback now tolerates empty names. The `settings-auth-status` path already used `textContent` (safe).
- **MED-2 (collab state integrity + sender guard):**
  - `CollabManager._clientId` — unique per-tab identity (`client_<ts>_<rand>`) replaces the shared `'anonymous'` literal, so anonymous peers no longer collide and echo suppression works correctly (was: all anonymous senders treated as self, messages dropped).
  - `_isValidMessage()` — structural validation of every inbound message (object shape, string `type`/`senderId`/`roomId`, room match) before any handling.
  - `_sanitizeGeometry()` — `WIDGET_MOVE` positions coerced to finite numbers clamped to `[0, 50]` before touching widget state.
  - `_isValidState()` — `STATE_SYNC` payloads must be a dashboard-shaped object (non-empty `pages` array of objects with string ids, and a `currentPageId` that exists in it) before being merged into `App.state`.
  - `USER_JOINED` now requires `user.name` to be a non-empty string before toasting.

Verified after this pass: `auth.js` / `collab.js` syntax OK, tests 8/8 pass, no raw `${u.*}` interpolation remains in `auth.js`.

Still open: **MED-3** (RLS / publish-lock client-side caveats), **LOW-1** (log injection), **LOW-6** (no `package.json`), and the doc drift in section 3. (HIGH-1 fixed — see section 8.)

---

## 8. Remediation log — HIGH-1 secret leak (2026-09-24)

**Finding:** `state.settings.aiApiKey` (plaintext Gemini/OpenAI key) was embedded in every share and publish URL hash via `PersistenceManager.encodeShare()`, and in exported `.dsbi` files.

**Fix (all in `scripts/persistence.js`):**
- `_sanitizeShareableSettings(settings)` — fail-closed denylist: any settings key matching `key|token|secret|password|credential|auth` is dropped before serialization. A false positive only omits a harmless preference from a link; a false negative would leak a credential.
- `_buildSharePayload(state, dataManager)` — single payload assembler used by `encodeShare()` (Share + Publish flows); settings pass through the sanitizer.
- `exportDashboard()` (.dsbi export) now applies the same sanitizer.
- `PersistenceManager` exported for Node (`if (typeof module !== 'undefined')`), matching the convention of `data.js`/`model.js`/`rls.js`.

**Scope re-verification:** `DataManager.serialise()` whitelists only `id/name/types/columns/rowCount/data/transform` — no REST auth headers or DB credentials travel in share/export payloads. `CollabManager.syncDashboardState` intentionally keeps full settings (cross-tab sync must not silently drop the user's saved key from their own private storage); the browser's same-origin policy already scopes that channel to the local user.

**Remaining hardening (follow-up, not part of HIGH-1):** keys entered via Settings still rest in plain `localStorage`/IndexedDB state on the user's own machine; migrating Settings to write through `SecretsVault` exclusively is tracked in `COMPLETION_STATUS.md`.

**Verified:** syntax OK; `test/runner.js` 14/14 pass, including 6 new regression tests asserting no secret values appear in sanitized settings or the serialized share payload.

---

## 9. Remediation log — measure engine string literals (2026-10-04)

**Finding:** the `MeasureEvaluator` tokenizer had no string-literal rule. The `"` / `'` characters were not in its alphabet, so the scanner silently skipped them and the enclosed text was re-read as a *column reference*. `_columnValues("big")` then coerced every row with `Number("big") || 0`, so:

```
IF(SUM(Revenue)>1000000,"big","small")   →   [0,0,0,… 240 zeros]
```

It failed **silently** — no error, and the result still looked superficially plausible. Any measure using text output (conditional labels, status tiers, categories) produced garbage. Numeric measures such as `IF(...,1,0)` were unaffected, which is why this went unnoticed.

**Two further bugs from the same root cause were found while fixing it:**
- `_columnValues` coerced *all* non-numeric values with `Number(v) || 0`, so categorical columns collapsed to `0`. `DISTINCTCOUNT(Product)` returned **1** instead of 5; `SUM/MAX/AVG` over text silently returned 0.
- `evaluate()` never checked for unconsumed tokens, so malformed input returned a partial result instead of failing.

**Fix (all in `scripts/model.js`):**
- `_scan()` — string literals (single or double quoted) are matched before bare identifiers and emitted as `{type:'str'}` tokens; the closing quote is optional in the pattern so an **unterminated literal is detected and reported** rather than being rescanned as an identifier. `\`, `\"`, `\'` escapes are decoded.
- `_parsePrimary()` — returns the decoded string for `str` tokens.
- `_parseConcat()` — new precedence level for DAX-style `&` concatenation. Two scalars produce a string; when either operand is a column (an array) the result is **element-wise** with the scalar broadcast across it.
- `_columnValues()` — preserves genuine text, coerces numerics/blanks/booleans for arithmetic.
- `_callFn()` — `COUNT` / `DISTINCTCOUNT` now operate on the passed array directly (no numeric coercion) and ignore blanks; the shared numeric input path filters to real numbers, so aggregates over text yield 0 rather than counting strings.
- `evaluate()` — throws `Unexpected trailing input` when tokens remain unconsumed.

**Verified:** `node test/runner.js` **34/34 pass** (up from 14) — 20 new assertions covering string literals (both branches, single quotes, nesting, empty string, escapes, concat scalar + element-wise), `DISTINCTCOUNT` on text columns, malformed-input rejection, and unchanged numeric behaviour. Regression proven by reverting `model.js` to the pre-fix version: 7 assertions fail and the runner exits non-zero. Re-checked live in Chromium against the Sales sample.

**Still open at the time:** the time-intelligence timezone off-by-one in `generateDateTable()` (`scripts/timeintel.js`) shifts every generated `Date` one day back for any timezone east of UTC, silently corrupting YTD/QTD/YoY windows — **fixed, see §10**; the vacuous `dedupe` test at `test/runner.js` (uses `column` instead of `columns`, and asserts a tautology); and the placeholder Google client ID at `scripts/auth.js:269`.

---

## 10. Remediation log — time-intel date dimension timezone off-by-one (2026-10-04)

**Finding:** `TimeIntel.generateDateTable()` mixed UTC and local time in three places. It parsed each raw cell with `new Date(r[dateColumn])` (date-only strings like `2025-03-20` are interpreted as **UTC** midnight), rebuilt the range start from **local** getters, then emitted the row key with `d.toISOString().slice(0,10)` (**UTC** again). Because the local-midnight instant is behind the UTC instant in any timezone east of UTC, every generated day was written one day early:

```
input 2025-03-20  →  emitted Date = 2025-03-19
input 2025-01-15  →  table starts 2025-01-14
```

West of UTC the same mix shifted the other way. This was worse than a display bug: `Date` is the join key that `_bounds()` matches to derive YTD/QTD/MTD/YoY/MoM windows, so every period boundary was silently off by a day. `timeintel.js` had **no tests and no `module.exports`**, so nothing caught it.

**Fix (all in `scripts/timeintel.js`):**
- New `_normalizeDate(value)` reduces Date / number / string inputs to a **local-midnight** `Date`. Date-only strings (optionally with a zone-less `00:00` time) are parsed from their digits, never through the UTC instant parser; anything else falls back to local getters. Must-min/max are taken over these normalized values, so the whole range is computed on one consistent calendar basis.
- New `_isoDate(d)` formats the row key from local components, removing the `toISOString()` round-trip entirely.
- `_uid()` is now guarded (`typeof App !== 'undefined'`) with a local fallback.
- Added `if (typeof module !== 'undefined') module.exports = TimeIntel;`, matching `data.js` / `model.js` / `rls.js`.

**Tests (`test/runner.js`):** the suite now stubs the `DataManager` / `App` globals and requires `timeintel.js`. 10 new assertions: the dimension's first/last day, a full row-by-row comparison against the expected contiguous calendar range (46 days for the fixture), derived `Year`/`Month`/`MonthNo`/`Quarter`/`DayOfWeek`/`IsWeekend`, zone-less midnight handling, and a **timezone sweep** that rebuilds the table in child processes under `Asia/Calcutta`, `Asia/Kathmandu`, `America/New_York`, `Pacific/Kiritimati` and `UTC`, asserting the first/last day and 351-row count hold in all of them.

**Verified:** `node test/runner.js` **44/44 pass**, exit 0 (up from 34). Regression proven by reverting `timeintel.js` to the pre-fix UTC/local mix: 6 assertions fail and the runner exits 1, with the sweep reporting `first:"2025-01-14"` for all four non-UTC zones and `UTC` passing (as expected — no offset). All 19 JS files pass `node --check`.

**Closed by §11:** the vacuous `dedupe` test and the missing `module.exports`. Still open: the placeholder Google client ID at `scripts/auth.js:269`.

---

## 11. Remediation log — vacuous dedupe test + module exports + wider coverage (2026-10-04)

**Finding (vacuous test):** the `TransformEngine` dedupe check in `test/runner.js` passed `{ op: 'dedupe', column: 'Region' }`, but `_dedupe` reads `step.columns` (plural). `cols` was therefore empty, so it deduped on `JSON.stringify(row)` and returned all 240 rows. The assertion was `transformed.length <= sample.rows.length` — a tautology that would have passed even if `_dedupe` were the identity function. The test proved nothing.

**Fix / new coverage (`test/runner.js`, `scripts/*.js`):**
- Dedupe now passes `columns: ['Region']` and asserts the real collapse: 240 rows → exactly 4, with 4 distinct regions.
- Added `TransformEngine` merge (left join keeps unmatched rows; inner join drops them), append (3 + 2 = 5), and pivot (4×5 = 20 cells, aggregate reconciled against a manual `SUM(Revenue)` for North/Laptop).
- Added `AuthManager._parseJwt`: decodes a hand-built base64url token and returns `null` (never throws) on a malformed one.
- Added `Storage` round-trip through its localStorage fallback (IndexedDB is absent under Node): nested-object set/get and del. The runner now awaits an async-check list before printing the summary.
- Added guarded `module.exports` to the 10 modules that lacked it: `app.js`, `auth.js`, `canvas.js`, `charts.js`, `collab.js`, `db.js`, `export.js`, `insights.js`, `storage.js`, `vault.js`. Every `scripts/*.js` file now exports.

**Verified:** `node test/runner.js` **52/52 pass**, exit 0 (up from 44). Regression proven for the dedupe fix by making `_dedupe` return its input: 1 assertion fails and the runner exits 1; restored, 52/52. All 19 JS files pass `node --check`. Browser smoke test against the served app: all 15 globals (`App`, `TimeIntel`, `InsightsEngine`, `Storage`, `SecretsVault`, `AuthManager`, `ChartEngine`, `CanvasManager`, `CollabManager`, `DBManager`, `ExportManager`, …) present and `App.state` initialised, with only the pre-existing `/ws/collab` 404 and Google-GIS errors in the console — the appended export guards are inert in the browser (`typeof module === 'undefined'`).

**Still outside the headless suite (browser/network-bound, exports added but no tests):** `insights` (AI/network), `vault` (WebCrypto), `db` (sql.js), `charts` / `canvas` / `app` (DOM), `collab` (WebSocket), `export` (Blob/URL). `app.js` additionally cannot be `require`d under Node because of top-level `window.addEventListener` calls; making it loadable would require a DOM shim.

---

## 12. Remediation log — app.js split into feature modules (2026-10-04)

**Finding:** `app.js` was 3,086 lines (~40% of the codebase) with 111 top-level members on the `App` object, including byte-identical duplicates of `_addFilter` / `_editFilter` / `_removeFilter`. It was the single biggest structural bottleneck and had no test coverage because it needs the DOM.

**Split (no behaviour change):** the `App` object literal was parsed and its members were moved **verbatim** into six feature modules that re-attach them with `Object.assign(App, {...})`. Modules load after `app.js` in `index.html`, so they merge before `DOMContentLoaded` runs `App.init()`.

| file | lines | contents |
|---|---|---|
| `scripts/app.js` | 818 (was 3086) | core: state, boot `init`/`_initPWA`, persistence, `_bindAll` hub, helpers, theme, modals, toasts |
| `scripts/app-filters.js` | 216 | filters, cross-filtering, drill-down, drill breadcrumb, filter modal |
| `scripts/app-measures.js` | 378 | model/relationship/measure/hierarchy UI, transforms, time-intel, insights |
| `scripts/app-visuals.js` | 673 | pages/tabs, widgets, viz panel, presentation, bookmarks bar rendering, auto-arrange, refresh |
| `scripts/app-share.js` | 450 | share/publish/import, chat, bookmark modal |
| `scripts/app-auth.js` | 163 | settings, report lock, secrets vault, connections modal |
| `scripts/app-data.js` | 417 | datasource modal, file upload, API / DB / stream sources |

27 core members stay in `app.js`; 81 moved to modules; the 3 duplicate filter methods are collapsed to one (last-wins was the effective behaviour, so nothing changes).

**Verified — behaviour unchanged:**
- **Source-identity proof:** all **108** member bodies are **code-identical** (whitespace-insensitive) to the pre-split `app.js`; nothing lost, nothing added, and no name is defined twice.
- **Headless inventory test** (`test/runner.js`): requires each module against a bare `App` and asserts all 81 moved members attach, app.js core defines exactly the 27 core members, and no moved member leaks back into `app.js`. Suite **52 → 63 pass**, exit 0.
- **Browser smoke test** (`test/smoke.html`): loads `index.html` in a same-origin iframe and asserts the app boots (`App.state` initialised, `currentPageId` set), all 108 members are present at runtime, and the page/sidebar render — **10/10 PASS** against a live server.
- **Functional probe** in the live app: `_addFilter`/`_editFilter`/`_removeFilter` mutate + re-render the filter list, `_addPage` updates page state, `openModelModal`/`closeModal` and `openDataModal` open/close correctly, and `MeasureEvaluator` still evaluates.
- All 19+6 JS files pass `node --check`.

> Note: `App` is declared with `const` in a classic script, so it is a global **lexical** binding, not a `window` property. The smoke test therefore inspects the app realm with `frame.contentWindow.eval(...)`, not `contentWindow.App`.

**How to run the smoke test:** serve the folder (e.g. `python -m http.server 3210` or `node server.js`) and open `/test/smoke.html`; the page reports PASS/FAIL and sets `document.title` + `window.__smoke`.

**Still open:** `app.js` core is 818 lines and still holds the ~450-line `_bindAll` wiring hub plus boot/persistence; that is the next candidate to split (event binding vs. state). `App` remains a single global object rather than real ES modules, which the no-build vanilla setup requires.

---

## 13. Remediation log — P0 / P1 / P2 hardening & feature completion (2026-12-06)

A comprehensive audit (2026-12-06) uncovered server auth/RBAC/denylist vulnerabilities, 6 unescaped client XSS sinks, an RLS filter bypass, broken end-to-end features (workspace routes, Time Intelligence, DAX measures in visuals, SQLite UI visibility, multi-select slicers, `fill` down, conditional formatting), stale docs (`COMPLETION_STATUS.md` / `smoke.html`), and staged private files in the root `.gemini` repo.

**P0 — Security & Git hygiene:**
- Unstaged private `.gemini` runtime files (`google_accounts.json`, `installation_id`, `projects.json`, `history/`, `tmp/`, `.kilo/`) and ignored them + DataStudio artifacts (`data/`, `temp_test_out.txt`) in `.gitignore`.
- `server.js`: replaced hardcoded fallback secrets with per-process `crypto.randomBytes(32)` secrets; enforced RS256/HS256 signatures in `verifyGoogleCredential()` + Google JWKS verification (`verifyGoogleIdToken()`) and removed the unsigned raw-user fallback on `POST /api/auth/google`; restricted demo `/api/auth/login` to loopback and capped demo roles at `editor`; enforced `exp` in `verifySignedToken()`; removed non-member fallback in `requireWorkspaceAccess()`; made `requireTenantAccess()` / `applyServerRLS()` fail closed and gated `/api/audit` + `/api/rls` to `owner` and `/api/refresh/jobs` POST to `editor`/`owner`; stripped plaintext `accessPassword` and tokens from `GET /api/publish/:id`; prevented 401 `<meta refresh>` + payload leaks and escaped `reportId` in `renderPublishedPage()`; blocked Windows case/backslash denylist bypasses (`/LOG/...`, `/log%5C...`); added WS `Origin` validation and room confinement.
- Client: fixed `DataManager.applyFilters()` filtering raw `data` instead of post-RLS `rows` and passed `sourceId` from `canvas.js`, `charts.js`, and `app-visuals.js`; escaped remaining XSS sinks in `openDataModal`, `_populateModelSelects`, `_renderModelModal`, `_bindTransforms`, `InsightsEngine.render`, `CanvasManager.buildElement` / `_renderGauge`, `_cardinalityHint`, and bookmark IDs; cleared `_pendingPass` in `SecretsVault.lock()`; moved Gemini key into `x-goog-api-key` header.

**P1 — Broken features & bugs:**
- Fixed `/api/workspaces/:id` path index (`parts[2]` / `parts[3]`) in `server.js`.
- Fixed `App._openPublishModal` typo → `openPublishModal()`; added `#model-header` collapse toggle and active stream cleanup on source delete.
- Fixed Time Intelligence end-to-end (`FiscalYear`, `'current'` bounds, `_resolveDateSource`, `YTD(Measure)` bare-name parsing in `MeasureEvaluator`, string/date comparisons in `_match` + `applyFilters`, star-schema `_expandFilters`, circular measure guard).
- Fixed `TransformEngine._fill` (down direction) and `_merge` (`right` / `outer` / 1:N joins); removed hardcoded `Revenue`/`Value`/`Amount` field restriction in `ChartEngine._matchesConditionalRule()`; preserved `multi: true` in `_activeFilters` and `_renderSlicer`; unhid SQLite UI in `app-data.js` and persisted `_apiMeta` for refresh; scoped `_addWidgetDirect` config reads; fixed `ExportManager.image()` canvas-to-PNG serialization, `CollabManager` `?room=` reconnection, `generateChatResponse` `count` aggregation, scatter `onClick` guard, and modal/auth listener leaks.

**P2 — Visual measures, persistence, supply-chain & docs:**
- Wired `ModelManager` measures (`measure:<name>`) into `app-visuals.js` field selects, `ChartEngine` (`_groupValues` / `_evalMeasureOnRows`), and `CanvasManager` KPI/Gauge cards.
- Moved server stores (`workspaces.json`, `published-reports.json`, `policy-rules.json`, `refresh-jobs.json`) into `DATA_DIR` (`data/`), blocked `/data/*` HTTP access, and added `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`, and `Content-Security-Policy` headers.
- Upgraded SheetJS `xlsx` from `0.18.5` to `0.20.3`, pinned verified SHA-384 `integrity` + `crossorigin="anonymous"` on all 7 CDN tags, updated `sw.js` (`datastudio-v4`) to cache trusted CDN assets for offline PWA use, removed unused `InsightsEngine.parseNLQuery()`, synced `test/smoke.html` to all 125 `App` members, and reconciled `COMPLETION_STATUS.md`.

**Verified:** `node --check` clean on all 25 JS files; `node test/runner.js` → **217 Passed, 0 Failed**.
