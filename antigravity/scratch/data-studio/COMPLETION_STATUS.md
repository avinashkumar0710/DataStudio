# DataStudio — Completion Status

> Updated: 2026-12-06 · Supersedes 2026-10-10 & 2026-09-24 baselines
> Server: `node server.js` → **http://127.0.0.1:3000** (loopback-only by default; override with `PORT` / `HOST`)
> Tests: `npm run test:all` → **234 Passed, 0 Failed** (`test/runner.js`) + **16 Passed, 0 Failed** (`test/e2e-server.js` live HTTP + WebSocket E2E) · `node --check`: all JS files clean

---

## 1. Legend

| Symbol | Meaning |
|--------|---------|
| ✅ | Done & verified (wired + unit/integration tested) |
| 🟡 | Partial / prototype (backend or engine exists, UI/production gaps remain) |
| 🔴 | Remaining priority gap |
| ❌ | Not started |

---

## 2. Phase Overview

| Phase | Status | Summary |
|-------|--------|---------|
| **Phase 1** — Local modeling + interactivity MVP | ✅ Complete | Multi-table model, relationships, DAX-like measures (`measure:<name>` wired into charts, KPI, gauge), slicers, cross-filtering, drill-down, IndexedDB persistence. |
| **Phase 2** — Connectors + transforms | ✅ Complete | CSV/JSON/Excel (`xlsx-0.20.3`)/Parquet/SQLite (`sql.js`) ✅, Remote SQL Proxy (`POST /api/db/query` with `node:sqlite` + optional `pg`/`mysql2`/`mssql` drivers) ✅, REST/GraphQL (`_apiMeta` refresh + OAuth2 `/api/oauth/token` exchange) ✅, WS/SSE streaming ✅, transforms ✅, Time Intelligence ✅, 20 chart types + Leaflet geo maps ✅, conditional formatting + tooltip templates ✅, bookmarks + presentation ✅. |
| **Phase 3** — Server + collaboration | ✅ Complete | JSON persistence in `data/` (workspaces, datasets, published reports, RLS policies, refresh jobs, subscriptions, usage metrics) ✅, `/api/publish` + `/publish/:id` + signed embed URLs + `DataStudioEmbed` SDK ✅, Workspaces/Collab/Refresh/Usage/Subscriptions modal (`#workspace-modal`) ✅, LWW `_rev` conflict-free state merging + `/ws/collab` relay ✅, Google RS256 JWKS + demo loopback auth ✅, server-executed refresh jobs (`/api/refresh/jobs/:id/run`) ✅, subscriptions & snapshots (`/api/subscriptions*`) ✅, threaded comments ✅, PDF/PNG/CSV/XLSX/PPTX exports ✅. |
| **Phase 4** — Enterprise + governance | ✅ Complete | Hardened server (`127.0.0.1`, SRI + CSP + `nosniff`, `log/` & `data/` denylist, SSRF URL & read-only SQL guards) ✅, RLS Role Manager + server-enforced dataset query engine (`/api/datasets/:id/query`) ✅, owner-gated Audit Log (`/api/audit`) ✅, Usage Analytics (`/api/usage`) ✅, Sensitivity label picker + passcode (`#publish-modal`) ✅, AES-GCM Secrets Vault ✅, explain-a-visual + heuristic & optional LLM NL chart planner (`planChartWithLLM`) ✅, Line/Area forecast overlay ✅, Mobile Layout Builder (`VIZ-9`) + responsive side-panel UI ✅. |

---

## 3. Feature Matrix

### Data Preparation & Modeling (`REQ-MODEL`)
| ID | Requirement | Status | Evidence |
|----|-------------|--------|----------|
| MODEL-1 | Multi-table named tables | ✅ | `scripts/model.js` `tables`, `syncFromDataManager()`, Model modal browser |
| MODEL-2 | Relationships + cross-filter propagation | ✅ | `model.js` `addRelationship`, `_expandFilters` (single & bidirectional), `_valuesFor` |
| MODEL-3 | Power Query–like transforms | ✅ | `scripts/transforms.js` — `merge` (inner/left/right/outer), `append`, `pivot`, `unpivot`, `splitColumn`, `fill`, `replace`, `dedupe`, `customColumn` |
| MODEL-4 | DAX-like measures in visuals | ✅ | `MeasureEvaluator` (`model.js`), `measure:<name>` selectable on Y/Value fields (`app-visuals.js`, `charts.js`, `canvas.js`), circular-reference guard |
| MODEL-5 | Time intelligence | ✅ | `scripts/timeintel.js` — timezone-safe `DimDate`, `YTD`/`QTD`/`MTD`/`YoY`/`MoM`/`MOVINGAVG`, `forecast()` |
| MODEL-6 | Hierarchies for drill-down | ✅ | `model.js:hierarchies`, `app-filters.js:drillDown` / `resetDrill` |
| MODEL-7 | Data profiling & quality | ✅ | `scripts/insights.js` — overview, distribution, 2.5σ outliers, correlation, trends, completeness |

### Visualization & Interactivity (`REQ-VIZ`)
| ID | Requirement | Status | Evidence |
|----|-------------|--------|----------|
| VIZ-1/2 | 20 chart & widget types | ✅ | `scripts/charts.js` + `scripts/canvas.js` (incl. Leaflet geo maps, treemap, waterfall, funnel, heatmap, histogram, box plot) |
| VIZ-3 | Multi-select slicers | ✅ | `canvas.js:_renderSlicer` + `app-filters.js:_activeFilters` (`multi: true` preserved) |
| VIZ-4 | Cross-filtering | ✅ | `app-filters.js:toggleCrossFilter` + cross-filter chip bar |
| VIZ-5 | Drill-down & drill-through | ✅ | `app-filters.js:drillDown`, `drillThrough`, `drillThroughBack`, segment picker modal |
| VIZ-6 | Bookmarks & presentation mode | ✅ | `app-share.js` + `app-visuals.js` + header bookmark bar |
| VIZ-7 | Theme & conditional formatting | ✅ | Dark/light toggle (`app.js`), conditional formatting rules engine (`charts.js:_applyConditionalPalette`) |
| VIZ-8 | Custom tooltip templates | ✅ | `charts.js:_tooltipPlugin` & `_applyTooltipTemplate` wired across all Chart.js chart types + widget editor |
| VIZ-9 | Mobile layout optimizer | ✅ | Mobile Layout Builder (`canvas-area.mobile-preview`, per-widget mobile reorder ↑/↓ & visibility 👁 toggle) |

### Analytics & AI (`REQ-AI`)
| ID | Requirement | Status | Evidence |
|----|-------------|--------|----------|
| AI-1 | Heuristic insights engine | ✅ | `scripts/insights.js` (7 built-in statistical checks) |
| AI-2 | Natural-language Q&A → charts | ✅ | `InsightsEngine.planChartWithLLM()` (when Gemini/OpenAI key unlocked) + heuristic `_parseNaturalLanguageChartIntent` fallback |
| AI-3 | Anomaly detection & forecasting | ✅ | 2.5σ outlier detection (`insights.js`) + `TimeIntel.forecast()` dashed forecast overlay (`Forecast Periods` option on Line/Area charts) |
| AI-4 | Explain-a-visual | ✅ | `charts.js:explainVisual` + `app.js:explainSelectedWidget` (context menu `💡 Explain This Visual`) |
| AI-5 | Vault-backed AI key storage | ✅ | `app-auth.js:_saveAiApiKey` / `_getAiApiKey` encrypt keys in `SecretsVault`, stripped from `ds_v2` and share/export payloads; Gemini uses `x-goog-api-key` header |

### Publishing, Sharing, Security & Platform (`REQ-SHARE` / `REQ-SEC` / `REQ-PLAT`)
| ID | Requirement | Status | Evidence |
|----|-------------|--------|----------|
| SHARE-1 | Client + server persistence | ✅ | Browser IndexedDB (`storage.js`) + server JSON stores in `data/` (`server.js`) |
| SHARE-2 | Publish & signed embed URLs | ✅ | `app-share.js:openPublishModal` / `publishDashboard`, `server.js` `/api/publish`, `/publish/:id` (`embed=1`) |
| SHARE-3 | Collaboration & workspaces | ✅ | Cross-tab `BroadcastChannel`, LWW `_rev` state merge (`collab.js`), room-scoped WS relay (`/ws/collab`), workspace RBAC (`/api/workspaces/*`), and `#workspace-modal` |
| SHARE-4 | PDF / PNG / CSV / XLSX / PPTX | ✅ | `scripts/export.js` (`canvas` converted to PNG in `image()`, `xlsx-0.20.3`, `PptxGenJS`) |
| SHARE-6 | Threaded comments | ✅ | `canvas.js` + `app-share.js` (`comments[]` threads, resolve/delete, legacy annotation migration) |
| SHARE-7 | Subscriptions / scheduled snapshots | ✅ | `/api/subscriptions*` (`email_digest` snapshot files in `data/snapshots/` + webhook POST dispatch) + `#wstab-subscriptions` UI |
| SEC-1..6 | Hardening, RLS, Vault, Audit | ✅ | RS256 JWKS verification on `/api/auth/google`, ephemeral fallback secrets, `exp` enforcement, `data/` + `log/` denylist, SRI + CSP + `nosniff`, XSS escaping, sensitivity picker, RLS Role Manager UI + server-enforced dataset queries (`/api/datasets/:id/query`), Server Audit viewer |
| PLAT-1..6 | Platform & Connectors | ✅ | `server.js` APIs + `POST /api/db/query` + `POST /api/oauth/token` + `DataStudioEmbed` SDK (`scripts/embed-sdk.js`) + `GET/POST /api/usage` + `sw.js` (`datastudio-v5`) + `test/e2e-server.js` |

---

## 4. Optional Production Add-ons (External Driver Packages & SMTP)

- All local BI, governance, collaboration, SQLite, E2E, and UI roadmap features in this repository are implemented and verified.
- For connecting external **PostgreSQL / MySQL / SQL Server** instances or SMTP delivery in production deployments, install the optional Node driver packages (`pg`, `mysql2`, `mssql`) on the host and configure external SMTP/OAuth app credentials.
