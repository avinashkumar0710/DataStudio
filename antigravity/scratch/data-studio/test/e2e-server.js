/* ==============================================
   DataStudio — Live HTTP & WebSocket E2E Suite (e2e-server.js)
   Spawns server.js on an isolated loopback port + temp DATA_DIR.
   ============================================== */
'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    console.log(`  ✅ PASS: ${msg}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${msg}`);
    failed++;
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && addr.port;
      srv.close(() => resolve(port));
    });
  });
}

function httpRequest({ host = '127.0.0.1', port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host, port, method, path: reqPath, headers: reqHeaders, agent: false }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function waitForHealth(port, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await httpRequest({ port, reqPath: '/api/health' });
      if (res.status === 200 && res.json && res.json.ok) return res;
    } catch (e) {}
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error('Server did not become healthy within timeout');
}

function openWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const onErr = (err) => { cleanup(); reject(err); };
    const onUnexpected = (_req, res) => {
      cleanup();
      const e = new Error(`Unexpected response: ${res && res.statusCode}`);
      e.statusCode = res && res.statusCode;
      reject(e);
    };
    const onOpen = () => { cleanup(); resolve(ws); };
    function cleanup() {
      ws.off('error', onErr);
      ws.off('unexpected-response', onUnexpected);
      ws.off('open', onOpen);
    }
    ws.on('error', onErr);
    ws.on('unexpected-response', onUnexpected);
    ws.on('open', onOpen);
  });
}

(async () => {
  console.log('==============================================');
  console.log('🌐 Running DataStudio Live HTTP + WebSocket E2E Tests');
  console.log('==============================================\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'datastudio-e2e-'));
  const port = await getFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const serverPath = path.join(__dirname, '..', 'server.js');
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATASTUDIO_DATA_DIR: tmpDir,
      DATASTUDIO_ADMIN_EMAILS: 'admin@e2e.test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const sockets = [];
  let childExited = new Promise(resolve => child.once('exit', resolve));

  try {
    const health = await waitForHealth(port);
    assert(health.status === 200 && health.json?.ok === true, 'GET /api/health responds 200 ok over TCP');

    // 2. HTML security headers
    const rootRes = await httpRequest({ port, reqPath: '/' });
    assert(
      rootRes.status === 200 &&
      rootRes.headers['x-content-type-options'] === 'nosniff' &&
      rootRes.headers['x-frame-options'] === 'SAMEORIGIN' &&
      rootRes.headers['referrer-policy'] === 'no-referrer' &&
      Boolean(rootRes.headers['content-security-policy']),
      'GET / sets nosniff, SAMEORIGIN, no-referrer, and Content-Security-Policy headers'
    );

    // 3. Static denylist enforcement
    const denyData = await httpRequest({ port, reqPath: '/data/workspaces.json' });
    const denyUpper = await httpRequest({ port, reqPath: '/DATA/workspaces.json' });
    const denyLog = await httpRequest({ port, reqPath: '/log/app.log' });
    assert(
      denyData.status === 403 && denyUpper.status === 403 && denyLog.status === 403,
      'Static denylist blocks /data/*, /DATA/*, and /log/* with 403'
    );

    // 4. Demo auth caps role at editor and issues verifiable session token
    const edLogin = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/auth/login',
      body: { user: { name: 'Ed', email: 'editor@e2e.test', role: 'owner' } }
    });
    const edToken = edLogin.json?.token || '';
    const edSession = await httpRequest({
      port,
      reqPath: '/api/auth/session',
      headers: { Authorization: `Bearer ${edToken}` }
    });
    assert(
      edLogin.status === 200 && edLogin.json?.user?.role === 'editor' && Boolean(edToken) &&
      edSession.status === 200 && edSession.json?.user?.role === 'editor',
      'Demo login caps self-claimed owner role at editor and /api/auth/session verifies Bearer token'
    );

    // 5. Audit RBAC rejects non-owner with 403
    const edAudit = await httpRequest({
      port,
      reqPath: '/api/audit',
      headers: { Authorization: `Bearer ${edToken}` }
    });
    assert(edAudit.status === 403, 'GET /api/audit rejects editor token with 403');

    // 6. Configured admin email receives owner role and can inspect audit log
    const ownerLogin = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/auth/login',
      body: { user: { name: 'Admin', email: 'admin@e2e.test' } }
    });
    const ownerToken = ownerLogin.json?.token || '';
    const ownerAudit = await httpRequest({
      port,
      reqPath: '/api/audit',
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert(
      ownerLogin.status === 200 && ownerLogin.json?.user?.role === 'owner' &&
      ownerAudit.status === 200 && Array.isArray(ownerAudit.json?.entries),
      'DATASTUDIO_ADMIN_EMAILS grants owner role and permits GET /api/audit'
    );

    // 7. Workspaces CRUD, member add, share token, and disk persistence in tmpDir
    const wsCreate = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/workspaces',
      headers: { Authorization: `Bearer ${edToken}` },
      body: { name: 'E2E Workspace' }
    });
    const wsId = wsCreate.json?.workspace?.id || '';
    const wsList = await httpRequest({
      port,
      reqPath: '/api/workspaces',
      headers: { Authorization: `Bearer ${edToken}` }
    });
    const wsMember = await httpRequest({
      port,
      method: 'POST',
      reqPath: `/api/workspaces/${encodeURIComponent(wsId)}/members`,
      headers: { Authorization: `Bearer ${edToken}` },
      body: { userId: 'bob@e2e.test', email: 'bob@e2e.test', role: 'viewer' }
    });
    const wsShare = await httpRequest({
      port,
      method: 'POST',
      reqPath: `/api/workspaces/${encodeURIComponent(wsId)}/share`,
      headers: { Authorization: `Bearer ${edToken}` },
      body: { role: 'viewer' }
    });
    const wsShareGet = await httpRequest({
      port,
      reqPath: `/workspace/${encodeURIComponent(wsId)}?token=${encodeURIComponent(wsShare.json?.token || '')}`
    });
    const wsDisk = fs.existsSync(path.join(tmpDir, 'workspaces.json'))
      ? fs.readFileSync(path.join(tmpDir, 'workspaces.json'), 'utf8')
      : '';
    assert(
      wsCreate.status === 200 && Boolean(wsId) &&
      wsList.status === 200 && (wsList.json?.workspaces || []).some(w => w.id === wsId && w.name === 'E2E Workspace') &&
      wsMember.status === 200 && (wsMember.json?.workspace?.members || []).some(m => m.email === 'bob@e2e.test') &&
      wsShare.status === 200 && Boolean(wsShare.json?.token) && Boolean(wsShare.json?.shareUrl) &&
      wsShareGet.status === 200 && wsShareGet.json?.workspace?.id === wsId &&
      wsDisk.includes('E2E Workspace'),
      'Workspace create/list/member/share endpoints work over HTTP and persist to DATA_DIR'
    );

    // 8. Refresh jobs lifecycle & persistence
    const rjCreate = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/refresh/jobs',
      headers: { Authorization: `Bearer ${edToken}` },
      body: { sourceId: 'e2e_sales', intervalMs: '5m', incremental: true }
    });
    const rjList = await httpRequest({
      port,
      reqPath: '/api/refresh/jobs',
      headers: { Authorization: `Bearer ${edToken}` }
    });
    const rjDisk = fs.existsSync(path.join(tmpDir, 'refresh-jobs.json'))
      ? fs.readFileSync(path.join(tmpDir, 'refresh-jobs.json'), 'utf8')
      : '';
    assert(
      rjCreate.status === 200 &&
      rjList.status === 200 && (rjList.json?.jobs || []).some(j => j.sourceId === 'e2e_sales') &&
      rjDisk.includes('e2e_sales'),
      'Refresh jobs endpoints schedule and persist jobs to DATA_DIR'
    );

    // 9. Publish confidentiality & secret stripping
    const pubCreate = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/publish',
      headers: { Authorization: `Bearer ${edToken}` },
      body: { title: 'Secret E2E', sensitivity: 'confidential', accessPassword: 'pw', data: { pages: [] } }
    });
    const pubId = pubCreate.json?.id || '';
    const pubUnauth = await httpRequest({
      port,
      reqPath: `/api/publish/${encodeURIComponent(pubId)}`
    });
    const pubAuth = await httpRequest({
      port,
      reqPath: `/api/publish/${encodeURIComponent(pubId)}`,
      headers: { Authorization: `Bearer ${edToken}` }
    });
    assert(
      pubCreate.status === 200 && Boolean(pubId) &&
      pubUnauth.status === 401 &&
      pubAuth.status === 200 &&
      pubAuth.json?.report?.id === pubId &&
      !('accessPassword' in (pubAuth.json?.report || {})) &&
      !('accessPasswordHash' in (pubAuth.json?.report || {})) &&
      !('token' in (pubAuth.json?.report || {})),
      'Confidential published report rejects unauthenticated GET and strips secrets on authorized GET'
    );

    // 10. WebSocket Origin enforcement
    let evilRejected = false;
    try {
      const badWs = await openWs(`ws://127.0.0.1:${port}/ws/collab?room=room-a`, { Origin: 'https://evil.example' });
      sockets.push(badWs);
    } catch (e) {
      evilRejected = e.statusCode === 403 || /403/.test(String(e.message));
    }
    assert(evilRejected, 'WebSocket upgrade rejects disallowed cross-origin requests with 403');

    // 11. WebSocket room isolation & echo suppression
    const wsA1 = await openWs(`ws://127.0.0.1:${port}/ws/collab?room=room-a`, { Origin: origin });
    const wsA2 = await openWs(`ws://127.0.0.1:${port}/ws/collab?room=room-a`, { Origin: origin });
    const wsB1 = await openWs(`ws://127.0.0.1:${port}/ws/collab?room=room-b`, { Origin: origin });
    sockets.push(wsA1, wsA2, wsB1);

    const a1Msgs = [];
    const a2Msgs = [];
    const b1Msgs = [];
    wsA1.on('message', m => a1Msgs.push(JSON.parse(String(m))));
    wsA2.on('message', m => a2Msgs.push(JSON.parse(String(m))));
    wsB1.on('message', m => b1Msgs.push(JSON.parse(String(m))));

    wsA1.send(JSON.stringify({ type: 'USER_JOINED', senderId: 'c1', user: { name: 'Ed' } }));
    await new Promise(r => setTimeout(r, 250));
    assert(
      a2Msgs.length === 1 && a2Msgs[0].type === 'USER_JOINED' && a2Msgs[0].roomId === 'room-a' &&
      a1Msgs.length === 0 && b1Msgs.length === 0,
      'WebSocket relay delivers messages to peers in the same room while isolating other rooms and suppressing sender echo'
    );

    // 12. SQL Proxy (node:sqlite + DML block + pg driver hint)
    const { DatabaseSync } = require('node:sqlite');
    const sqliteFile = path.join(tmpDir, 'e2e.sqlite');
    const tmpDb = new DatabaseSync(sqliteFile);
    tmpDb.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, region TEXT, amount REAL); INSERT INTO orders (region, amount) VALUES (\'North\', 120), (\'South\', 80);');
    tmpDb.close();

    const dbRes = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/db/query',
      headers: { Authorization: `Bearer ${edToken}` },
      body: { dialect: 'sqlite', connection: sqliteFile, sql: 'SELECT region, amount FROM orders ORDER BY id' }
    });
    const dbBadSql = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/db/query',
      headers: { Authorization: `Bearer ${edToken}` },
      body: { dialect: 'sqlite', connection: sqliteFile, sql: 'DROP TABLE orders' }
    });
    const dbPg = await httpRequest({
      port,
      method: 'POST',
      reqPath: '/api/db/query',
      headers: { Authorization: `Bearer ${edToken}` },
      body: { dialect: 'postgres', connection: 'postgres://localhost/test', sql: 'SELECT 1' }
    });
    assert(
      dbRes.status === 200 && Array.isArray(dbRes.json?.rows) && dbRes.json.rows.length === 2 && dbRes.json.rows[0].region === 'North' &&
      dbBadSql.status === 400 &&
      (dbPg.status === 501 || dbPg.status === 400 || dbPg.status === 200),
      'POST /api/db/query executes read-only SQLite queries, blocks DML, and reports missing SQL drivers cleanly'
    );

    // Local mock OAuth2 + JSON feed + Webhook server on loopback
    let capturedWebhook = null;
    const mockSrv = http.createServer((mReq, mRes) => {
      const chunks = [];
      mReq.on('data', c => chunks.push(c));
      mReq.on('end', () => {
        const bodyTxt = Buffer.concat(chunks).toString('utf8');
        if (mReq.url === '/oauth/token' && mReq.method === 'POST') {
          mRes.writeHead(200, { 'Content-Type': 'application/json' });
          mRes.end(JSON.stringify({ access_token: 'e2e_oauth_tok', token_type: 'Bearer', expires_in: 3600 }));
          return;
        }
        if (mReq.url === '/feed.json') {
          mRes.writeHead(200, { 'Content-Type': 'application/json' });
          mRes.end(JSON.stringify([{ Region: 'North', Amount: 250, updatedAt: '2026-01-01T00:00:00Z' }]));
          return;
        }
        if (mReq.url === '/webhook' && mReq.method === 'POST') {
          try { capturedWebhook = JSON.parse(bodyTxt); } catch (e) {}
          mRes.writeHead(200, { 'Content-Type': 'application/json' });
          mRes.end(JSON.stringify({ received: true }));
          return;
        }
        mRes.writeHead(404);
        mRes.end();
      });
    });
    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const mockPort = mockSrv.address().port;

    try {
      // 13. OAuth2 token exchange + SSRF block
      const oauthOk = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/oauth/token',
        headers: { Authorization: `Bearer ${edToken}` },
        body: { tokenUrl: `http://127.0.0.1:${mockPort}/oauth/token`, grantType: 'authorization_code', code: 'abc123', clientId: 'cid' }
      });
      const oauthSsrf = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/oauth/token',
        headers: { Authorization: `Bearer ${edToken}` },
        body: { tokenUrl: 'http://169.254.169.254/latest/meta-data/', grantType: 'client_credentials' }
      });
      assert(
        oauthOk.status === 200 && oauthOk.json?.access_token === 'e2e_oauth_tok' &&
        oauthSsrf.status === 400,
        'POST /api/oauth/token exchanges credentials via OAuth endpoint and blocks SSRF metadata URLs'
      );

      // 14. Server-enforced dataset storage + RLS filtering query
      const dsUp = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/datasets',
        headers: { Authorization: `Bearer ${edToken}` },
        body: {
          id: 'ds_rls_e2e',
          name: 'Sales RLS',
          rows: [{ Region: 'North', Sales: 100 }, { Region: 'South', Sales: 200 }]
        }
      });
      const rlsRule = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/rls',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { name: 'Editor North Only', role: 'editor', source: 'ds_rls_e2e', field: 'Region', operator: 'equals', value: 'North', enabled: true }
      });
      const dsQueryEd = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/datasets/ds_rls_e2e/query',
        headers: { Authorization: `Bearer ${edToken}` },
        body: {}
      });
      assert(
        dsUp.status === 200 && rlsRule.status === 200 &&
        dsQueryEd.status === 200 && dsQueryEd.json?.rows?.length === 1 && dsQueryEd.json.rows[0].Region === 'North',
        'Server dataset query enforces server-side RLS policies before returning rows'
      );

      // 15. Server-executed scheduled refresh run against mock HTTP feed
      const rjLiveCreate = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/refresh/jobs',
        headers: { Authorization: `Bearer ${edToken}` },
        body: { sourceId: 'feed_e2e', intervalMs: '5m', incremental: false, metadata: { url: `http://127.0.0.1:${mockPort}/feed.json` } }
      });
      const liveJobId = rjLiveCreate.json?.job?.id || '';
      const rjLiveRun = await httpRequest({
        port,
        method: 'POST',
        reqPath: `/api/refresh/jobs/${encodeURIComponent(liveJobId)}/run`,
        headers: { Authorization: `Bearer ${edToken}` },
        body: {}
      });
      const feedQuery = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/datasets/feed_e2e/query',
        headers: { Authorization: `Bearer ${edToken}` },
        body: {}
      });
      assert(
        rjLiveRun.status === 200 && rjLiveRun.json?.result?.count === 1 &&
        feedQuery.status === 200 && feedQuery.json?.rows?.[0]?.Amount === 250,
        'POST /api/refresh/jobs/:id/run fetches upstream feed and populates server dataset store'
      );

      // 16. Subscriptions (webhook + email_digest snapshot + delete) and Usage monitoring
      const subHook = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/subscriptions',
        headers: { Authorization: `Bearer ${edToken}` },
        body: { reportId: pubId, recipient: 'ops@e2e.test', channel: 'webhook', webhookUrl: `http://127.0.0.1:${mockPort}/webhook`, cadence: 'daily' }
      });
      const hookSubId = subHook.json?.subscription?.id || '';
      const subHookDisp = await httpRequest({
        port,
        method: 'POST',
        reqPath: `/api/subscriptions/${encodeURIComponent(hookSubId)}/dispatch`,
        headers: { Authorization: `Bearer ${edToken}` },
        body: {}
      });
      const subEmail = await httpRequest({
        port,
        method: 'POST',
        reqPath: '/api/subscriptions',
        headers: { Authorization: `Bearer ${edToken}` },
        body: { reportId: pubId, recipient: 'exec@e2e.test', channel: 'email_digest', cadence: 'weekly' }
      });
      const emailSubId = subEmail.json?.subscription?.id || '';
      const subEmailDisp = await httpRequest({
        port,
        method: 'POST',
        reqPath: `/api/subscriptions/${encodeURIComponent(emailSubId)}/dispatch`,
        headers: { Authorization: `Bearer ${edToken}` },
        body: {}
      });
      const subDel = await httpRequest({
        port,
        method: 'DELETE',
        reqPath: `/api/subscriptions/${encodeURIComponent(emailSubId)}`,
        headers: { Authorization: `Bearer ${edToken}` }
      });
      const usageRes = await httpRequest({
        port,
        reqPath: '/api/usage',
        headers: { Authorization: `Bearer ${edToken}` }
      });
      assert(
        subHook.status === 200 && subHookDisp.status === 200 && capturedWebhook && capturedWebhook.reportId === pubId &&
        subEmail.status === 200 && subEmailDisp.status === 200 && Boolean(subEmailDisp.json?.delivery?.snapshotFile) &&
        subDel.status === 200 &&
        usageRes.status === 200 && (usageRes.json?.metrics?.dbQueries || 0) >= 1 && (usageRes.json?.metrics?.datasetQueries || 0) >= 2 && (usageRes.json?.metrics?.oauthExchanges || 0) >= 1 && (usageRes.json?.metrics?.refreshRuns || 0) >= 1,
        'Subscriptions dispatch webhook & email_digest snapshots, DELETE removes subscription, and /api/usage tracks live counters'
      );
    } finally {
      await new Promise(resolve => mockSrv.close(resolve));
    }
  } catch (err) {
    console.error(`  ❌ FAIL: Unexpected E2E harness error: ${err.stack || err.message}`);
    failed++;
  } finally {
    for (const s of sockets) {
      try { s.terminate(); } catch (e) {}
    }
    if (!child.killed) {
      try { child.kill(); } catch (e) {}
    }
    await Promise.race([childExited, new Promise(r => setTimeout(r, 1500))]);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  console.log('\n==============================================');
  console.log(`📊 E2E TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('==============================================');
  process.exit(failed > 0 ? 1 : 0);
})();
