# DataStudio

A local-first, zero-build, interactive Business Intelligence workspace built with vanilla HTML/CSS/JavaScript and a hardened Node.js companion server ([server.js](./server.js)).

---

## Quick Start

```bash
npm install
npm start
```

Open **http://127.0.0.1:3000** in your browser. (`server.js` binds to loopback `127.0.0.1` by default.)

---

## Core Capabilities

- **Data Connectors**: CSV, TSV, JSON, Excel (`xlsx-0.20.3` with SRI), Parquet (`hyparquet@1.14.0/+esm`), local SQLite (`sql.js`), Remote SQL Proxy (`POST /api/db/query` supporting built-in `node:sqlite` and optional `pg` / `mysql2` / `mssql`), REST / GraphQL + OAuth2 token exchange (`POST /api/oauth/token`), and WebSocket / SSE streams.
- **Semantic Modeling & Prep**: Star-schema relationships (single & bidirectional), DAX-like calculated measures (`SUM`, `AVG`, `MIN`, `MAX`, `COUNT`, `COUNTROWS`, `DISTINCTCOUNT`, `DIVIDE`, `IF`, `AND`, `OR`, `NOT`, `YTD`, `QTD`, `MTD`, `YoY`, `MoM`, `MOVINGAVG`), Power Query–style transforms (`merge`, `append`, `pivot`, `unpivot`, `splitColumn`, `fill`, `replace`, `dedupe`, `customColumn`), drill-down hierarchies, and Time Intelligence `DimDate` generation.
- **Visualizations & Analytics**: 20 visual types (bar, horizontal bar, line, area, pie, donut, scatter, bubble, mixed bar+line, KPI, table, gauge, multi-select slicer, treemap, waterfall, funnel, heatmap, histogram, box plot, Leaflet geo maps), linear `TimeIntel.forecast()` dashed overlay (`Forecast Periods`), universal custom tooltip templates, conditional formatting rules, explain-a-visual, heuristic + optional LLM NL chart planning, bookmarks, presentation mode, threaded widget comments, and a `410px` Mobile Layout Builder.
- **Governance, Sharing & Collaboration**: AES-GCM + PBKDF2 Secrets Vault, client & server-enforced Row-Level Security (`/api/rls` + `/api/datasets/:id/query`), workspaces RBAC + share URLs, room-scoped WebSocket collaboration relay (`/ws/collab`) with LWW `_rev` state merge, server-executed refresh jobs (`/api/refresh/jobs*`), subscriptions & webhook/digest snapshots (`/api/subscriptions*`), owner-gated audit trail (`/api/audit`), live usage analytics (`/api/usage`), report publishing with sensitivity labels & optional passcodes, and the `DataStudioEmbed` iframe SDK ([scripts/embed-sdk.js](./scripts/embed-sdk.js)).
- **Exports & Offline PWA**: PDF, PNG, CSV, Excel (`.xlsx`), PowerPoint (`.pptx`), `.dsbi` portable dashboards, and Service Worker caching ([sw.js](./sw.js)).

---

## Configuration (Environment Variables)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP & WebSocket listening port |
| `HOST` | `127.0.0.1` | Bind address (loopback by default) |
| `DATASTUDIO_DATA_DIR` | `./data` | Persistent JSON store directory (workspaces, datasets, published reports, RLS policies, refresh jobs, subscriptions, usage metrics, snapshots) |
| `DATASTUDIO_SESSION_SECRET` | Random ephemeral | HMAC-SHA256 signing secret for user session tokens (set in production so sessions survive restarts) |
| `DATASTUDIO_REPORT_SECRET` | Random ephemeral | HMAC-SHA256 signing secret for published report, embed & workspace share tokens |
| `DATASTUDIO_ADMIN_EMAILS` | `""` | Comma-separated allowlist of emails granted `owner` role (demo login caps other users at `editor`) |
| `GOOGLE_CLIENT_ID` | `""` | Google Identity Services OAuth Client ID for `POST /api/auth/google` RS256 JWKS verification |

### Optional External SQL Drivers

Built-in SQLite queries work out of the box on Node 24+ via `node:sqlite`. To proxy live PostgreSQL, MySQL, or SQL Server queries via `POST /api/db/query`, install the corresponding package:

```bash
npm install pg       # PostgreSQL
npm install mysql2   # MySQL
npm install mssql    # SQL Server
```

---

## Testing

```bash
npm test         # Run unit & security regression tests (test/runner.js)
npm run test:e2e # Run live TCP HTTP + WebSocket E2E tests (test/e2e-server.js)
npm run test:all # Run both suites end-to-end
```

For browser smoke testing, open `http://127.0.0.1:3000/test/smoke.html`. See [COMPLETION_STATUS.md](./COMPLETION_STATUS.md) for the detailed feature matrix.
