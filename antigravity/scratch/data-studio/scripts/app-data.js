/* ==============================================
   DataStudio - App feature module: data (app-data.js)
   Split out of app.js; attaches its methods to the App object.
   Must be loaded after app.js (see index.html).
   ============================================== */
'use strict';

Object.assign(App, {
  openDataModal(srcId) {
    const src = DataManager.getSource(srcId);
    if (!src) { this.toast('Source not found.','error'); return; }
    Logger.action('Data view opened', { srcId, name: src.name, rows: src.rowCount });
    document.getElementById('data-modal-title').textContent = src.name;
    document.getElementById('data-modal-meta').textContent =
      `${src.rowCount.toLocaleString()} rows · ${src.columns.length} columns`;

    const cols = src.columns;
    const head = '<tr><th>#</th>' + cols.map(c=>`<th title="${this._esc(c)}">${this._esc(c)}<span class="col-type">${src.types[c]==='number'?'123':src.types[c]==='date'?'DATE':'ABC'}</span></th>`).join('') + '</tr>';
    const body = src.data.map((row, i) =>
      '<tr>' + `<td class="row-num">${i+1}</td>` + cols.map(c=>{
        const v = row[c];
        const cls = src.types[c]==='number' ? 'cell-num' : '';
        const txt = (v===null||v===undefined||v==='') ? '' : String(v);
        return `<td class="${cls}" title="${this._esc(txt)}">${this._esc(txt)}</td>`;
      }).join('') + '</tr>'
    ).join('');

    document.getElementById('data-table-head').innerHTML = head;
    document.getElementById('data-table-body').innerHTML = body;
    this.openModal('data-modal');
  },

  /* ─────────────────────────────────────────────
     CONTEXT MENU
  ───────────────────────────────────────────── */
  _bindFileUpload() {
    const zone = document.getElementById('drop-zone');
    const inp  = document.getElementById('file-input');

    const handle = async file => {
      try {
        let data;
        const lower = file.name.toLowerCase();
        if (/\.xlsx?$/i.test(lower)) {
          const buf = await file.arrayBuffer();
          data = await DataManager.parseXLSX(buf);
        } else if (/\.parquet$/i.test(lower)) {
          const buf = await file.arrayBuffer();
          data = await DataManager.parseParquet(buf);
        } else if (/\.json$/i.test(lower)) {
          const text = await file.text();
          data = DataManager.parseJSON(text);
        } else {
          const text = await file.text();
          data = await DataManager.parseCSV(text);
        }
        if (!data.length) throw new Error('File is empty or has no rows.');
        this._pendingFile = { name: file.name.replace(/\.[^.]+$/, ''), data };
        this._showFilePreview(data, file.name);
      } catch(e) { this.toast(`Parse error: ${e.message}`,'error'); }
    };

    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('dragover'); if (e.dataTransfer.files[0]) handle(e.dataTransfer.files[0]); });
    inp.addEventListener('change', () => { if (inp.files[0]) handle(inp.files[0]); });

    document.getElementById('cancel-upload-btn').addEventListener('click', () => {
      document.getElementById('file-preview').style.display = 'none';
      document.getElementById('drop-zone').style.display = 'flex';
      this._pendingFile = null;
    });

    document.getElementById('confirm-upload-btn').addEventListener('click', () => {
      if (!this._pendingFile) return;
      const id  = this._uid();
      const src = DataManager.addSource(id, this._pendingFile.name, this._pendingFile.data);
      this.state.activeSourceId = id;
      this._pendingFile = null;
      document.getElementById('file-preview').style.display = 'none';
      document.getElementById('drop-zone').style.display = 'flex';
      this.saveState();
      this.closeModal('datasource-modal');
      this._renderSidebar();
      this.toast(`"${src.name}" imported — ${src.rowCount} rows ✅`,'success');
      window.dispatchEvent(new CustomEvent('ds:auto-analyze-source', { detail: { sourceId: id } }));
    });
  },

  _showFilePreview(data, filename) {
    const cols = Object.keys(data[0] || {});
    document.getElementById('preview-info').innerHTML =
      `<strong>${this._esc(filename)}</strong> — ${data.length.toLocaleString()} rows · ${cols.length} columns`;
    const rows = data.slice(0,5);
    document.getElementById('preview-table').innerHTML =
      `<thead><tr>${cols.map(c=>`<th>${this._esc(c)}</th>`).join('')}</tr></thead>`
      +`<tbody>${rows.map(r=>`<tr>${cols.map(c=>`<td>${this._esc(r[c]??'')}</td>`).join('')}</tr>`).join('')}</tbody>`;
    document.getElementById('drop-zone').style.display   = 'none';
    document.getElementById('file-preview').style.display = 'block';
  },

  /* ─────────────────────────────────────────────
     API SOURCE
  ───────────────────────────────────────────── */
  _normalizeApiAuth(authValue, headers = {}) {
    const value = typeof authValue === 'string' ? authValue.trim() : '';
    if (!value) return headers;

    if (/^Bearer\s+/i.test(value) || /^Basic\s+/i.test(value) || /^Token\s+/i.test(value)) {
      headers.Authorization = value;
      return headers;
    }

    const apiKeyMatch = /^ApiKey\s*:\s*([^:]+)\s*:\s*(.+)$/i.exec(value);
    if (apiKeyMatch) {
      const [, headerName, headerValue] = apiKeyMatch;
      headers[headerName.trim()] = headerValue.trim();
      return headers;
    }

    const headerMatch = /^Header\s*:\s*([^:]+)\s*:\s*(.+)$/i.exec(value);
    if (headerMatch) {
      const [, headerName, headerValue] = headerMatch;
      headers[headerName.trim()] = headerValue.trim();
      return headers;
    }

    headers.Authorization = value;
    return headers;
  },

  _buildApiRequestConfig({ url, method = 'GET', auth = '', body = '', isGraphQL = false, headers = {} } = {}) {
    const opts = {
      method: String(method || 'GET').toUpperCase(),
      headers: { ...(headers || {}) }
    };

    const authHeaders = this._normalizeApiAuth(auth, opts.headers);
    const queryText = typeof body === 'string' ? body.trim() : '';

    if (isGraphQL || opts.method === 'POST') {
      opts.headers['Content-Type'] = opts.headers['Content-Type'] || 'application/json';
      if (isGraphQL) {
        opts.body = JSON.stringify({ query: queryText || '{ __typename }' });
      } else if (queryText) {
        opts.body = queryText;
      }
    }

    if (isGraphQL) {
      const current = opts.headers.Authorization;
      if (current && !current.toLowerCase().startsWith('bearer ') && !current.toLowerCase().startsWith('basic ') && !current.toLowerCase().startsWith('token ')) {
        opts.headers.Authorization = current;
      }
    }

    return opts;
  },

  _bindAPISource() {
    let testData = null;
    let lastApiMeta = null;

    document.getElementById('oauth-fetch-btn')?.addEventListener('click', async () => {
      const statusEl = document.getElementById('oauth-status');
      const tokenUrl = document.getElementById('oauth-token-url')?.value.trim() || '';
      const grantType = document.getElementById('oauth-grant-type')?.value || 'authorization_code';
      const clientId = document.getElementById('oauth-client-id')?.value.trim() || '';
      const clientSecret = document.getElementById('oauth-client-secret')?.value.trim() || '';
      const codeOrRefresh = document.getElementById('oauth-code')?.value.trim() || '';
      const redirectUri = document.getElementById('oauth-redirect-uri')?.value.trim() || '';
      const scope = document.getElementById('oauth-scope')?.value.trim() || '';
      if (!tokenUrl) { this.toast('Enter an OAuth Token URL.', 'error'); return; }
      const token = localStorage.getItem('ds_session_token');
      if (!token) { this.toast('Sign in first to run server-side OAuth2 token exchange.', 'error'); return; }
      if (statusEl) statusEl.textContent = 'Exchanging token via /api/oauth/token...';
      try {
        const res = await fetch('/api/oauth/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            tokenUrl,
            grantType,
            clientId,
            clientSecret,
            code: grantType === 'authorization_code' ? codeOrRefresh : undefined,
            refreshToken: grantType === 'refresh_token' ? codeOrRefresh : undefined,
            redirectUri,
            scope
          })
        });
        const json = await res.json();
        if (!res.ok || !json.ok || !json.access_token) {
          if (statusEl) statusEl.textContent = `OAuth error: ${json.error || res.status}`;
          this.toast(json.error || 'Token exchange failed.', 'error');
          return;
        }
        const scheme = json.token_type || 'Bearer';
        const authInput = document.getElementById('api-auth');
        if (authInput) authInput.value = `${scheme} ${json.access_token}`;
        if (statusEl) statusEl.textContent = `✅ Token exchanged (${scheme}) and filled into Authorization Header.`;
        this.toast('OAuth2 access token acquired!', 'success');
      } catch (e) {
        if (statusEl) statusEl.textContent = `OAuth error: ${e.message}`;
        this.toast(`OAuth error: ${e.message}`, 'error');
      }
    });

    document.getElementById('test-api-btn').addEventListener('click', async () => {
      const url  = document.getElementById('api-url').value.trim();
      const path = document.getElementById('api-path').value.trim();
      const auth = document.getElementById('api-auth').value.trim();
      const method = (document.getElementById('api-method')?.value || 'GET').toUpperCase();
      const body = (document.getElementById('api-body')?.value || '').trim();
      const isGraphQL = Boolean(document.getElementById('api-graphql')?.checked);
      if (!url) { this.toast('Enter an API URL.','error'); return; }
      const btn = document.getElementById('test-api-btn');
      btn.textContent = 'Testing…'; btn.disabled = true;
      try {
        const req = this._buildApiRequestConfig({ url, method, auth, body, isGraphQL });
        const res = await fetch(url, req);
        if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
        const json = await res.json();
        const data = DataManager.parseJSON(JSON.stringify(json), path);
        testData = data;
        lastApiMeta = { url, method, path, auth, body, isGraphQL };
        const cols = Object.keys(data[0] || {});
        document.getElementById('api-preview-info').innerHTML =
          `✅ Connected · <strong>${data.length.toLocaleString()}</strong> records · ${cols.length} columns`;
        const rows = data.slice(0,4);
        document.getElementById('api-preview-table').innerHTML =
          `<thead><tr>${cols.map(c=>`<th>${this._esc(c)}</th>`).join('')}</tr></thead>`
          +`<tbody>${rows.map(r=>`<tr>${cols.map(c=>`<td>${this._esc(r[c]??'')}</td>`).join('')}</tr>`).join('')}</tbody>`;
        document.getElementById('api-preview-section').style.display = 'block';
        document.getElementById('confirm-api-btn').disabled = false;
        this.toast('API connected!','success');
      } catch(e) { this.toast(`API Error: ${e.message}`,'error'); testData=null; lastApiMeta=null; }
      finally { btn.textContent='Test Connection'; btn.disabled=false; }
    });

    document.getElementById('confirm-api-btn').addEventListener('click', () => {
      if (!testData) return;
      const url  = document.getElementById('api-url').value;
      const name = decodeURIComponent(url.split('/').filter(Boolean).pop() || 'API Data');
      const id   = this._uid();
      const src  = DataManager.addSource(id, name, testData);
      if (lastApiMeta) src._apiMeta = { ...lastApiMeta };
      this.state.activeSourceId = id;
      testData = null;
      lastApiMeta = null;
      document.getElementById('api-preview-section').style.display='none';
      document.getElementById('confirm-api-btn').disabled=true;
      this.saveState(); this.closeModal('datasource-modal'); this._renderSidebar();
      this.toast(`"${src.name}" imported — ${src.rowCount} rows ✅`,'success');
      window.dispatchEvent(new CustomEvent('ds:auto-analyze-source', { detail: { sourceId: id } }));
    });
  },

  /* ─────────────────────────────────────────────
     DATABASE (SQLite) SOURCE
  ───────────────────────────────────────────── */
  _bindDBSource() {
    const fileInput = document.getElementById('db-file-input');
    const tablesSelect = document.getElementById('db-tables-select');
    const queryInput = document.getElementById('db-query-input');
    const loadBtn = document.getElementById('db-load-btn');
    const cancelBtn = document.getElementById('db-cancel-btn');
    const statusEl = document.getElementById('db-status');
    const tablesGroup = document.getElementById('db-tables-group');
    const queryGroup = document.getElementById('db-query-group');
    const actionsEl = document.getElementById('db-actions');

    let currentDb = null;

    const dbLocalBtn = document.getElementById('db-mode-local-btn');
    const dbRemoteBtn = document.getElementById('db-mode-remote-btn');
    const dbLocalPanel = document.getElementById('db-local-panel');
    const dbRemotePanel = document.getElementById('db-remote-panel');
    dbLocalBtn?.addEventListener('click', () => {
      if (dbLocalPanel) dbLocalPanel.style.display = 'block';
      if (dbRemotePanel) dbRemotePanel.style.display = 'none';
    });
    dbRemoteBtn?.addEventListener('click', () => {
      if (dbLocalPanel) dbLocalPanel.style.display = 'none';
      if (dbRemotePanel) dbRemotePanel.style.display = 'block';
    });
    document.getElementById('db-remote-run-btn')?.addEventListener('click', async () => {
      const dialect = document.getElementById('db-dialect')?.value || 'postgres';
      const connection = document.getElementById('db-conn-string')?.value.trim() || '';
      const sql = document.getElementById('db-remote-sql')?.value.trim() || '';
      const rStatus = document.getElementById('db-remote-status');
      const token = localStorage.getItem('ds_session_token');
      if (!sql) { this.toast('Enter a read-only SQL query.', 'error'); return; }
      if (!token) { this.toast('Sign in first to execute server SQL queries.', 'error'); return; }
      if (rStatus) rStatus.textContent = `Running ${dialect} query on server...`;
      try {
        const res = await fetch('/api/db/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ dialect, connection, sql, limit: 5000 })
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          if (rStatus) rStatus.textContent = json.error || `HTTP ${res.status}`;
          this.toast(json.error || 'SQL query failed.', 'error');
          return;
        }
        const rows = Array.isArray(json.rows) ? json.rows : [];
        if (!rows.length) {
          if (rStatus) rStatus.textContent = 'Query succeeded (0 rows returned).';
          this.toast('Query returned 0 rows.', 'info');
          return;
        }
        const id = this._uid();
        const src = DataManager.addSource(id, `SQL (${dialect})`, rows);
        this.state.activeSourceId = id;
        this.saveState(); this.closeModal('datasource-modal'); this._renderSidebar();
        if (rStatus) rStatus.textContent = `Imported ${src.rowCount} rows from ${dialect}.`;
        this.toast(`"${src.name}" loaded — ${src.rowCount} rows ✅`, 'success');
        window.dispatchEvent(new CustomEvent('ds:auto-analyze-source', { detail: { sourceId: id } }));
      } catch (e) {
        if (rStatus) rStatus.textContent = `Error: ${e.message}`;
        this.toast(`SQL proxy error: ${e.message}`, 'error');
      }
    });

    cancelBtn?.addEventListener('click', () => {
      if (fileInput) fileInput.value = '';
      if (statusEl) statusEl.style.display = 'none';
      if (tablesGroup) tablesGroup.style.display = 'none';
      if (queryGroup) queryGroup.style.display = 'none';
      if (actionsEl) actionsEl.style.display = 'none';
    });

    fileInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (statusEl) { statusEl.style.display = 'block'; statusEl.textContent = 'Loading database...'; statusEl.className = 'db-status'; }
      if (loadBtn) loadBtn.disabled = true;
      tablesSelect.innerHTML = '<option>Loading tables…</option>';
      tablesSelect.disabled = true;
      try {
        await DBManager.loadFile(await file.arrayBuffer());
        currentDb = DBManager.db;
        const tables = DBManager.tables();
        if (!tables.length) throw new Error('No tables found in database.');
        tablesSelect.innerHTML = tables.map(t => `<option value="${this._esc(t)}">${this._esc(t)}</option>`).join('');
        tablesSelect.disabled = false;
        queryInput.value = `SELECT * FROM "${tables[0]}" LIMIT 5000;`;
        if (tablesGroup) tablesGroup.style.display = 'block';
        if (queryGroup) queryGroup.style.display = 'block';
        if (actionsEl) actionsEl.style.display = 'flex';
        statusEl.textContent = `Loaded: ${tables.length} table(s). Select a table and click "Load as Dataset".`;
        statusEl.className = 'db-status success';
      } catch (err) {
        statusEl.textContent = `Error: ${err.message}`;
        statusEl.className = 'db-status error';
        tablesSelect.innerHTML = '<option>No tables</option>';
        tablesSelect.disabled = true;
        if (tablesGroup) tablesGroup.style.display = 'none';
        if (queryGroup) queryGroup.style.display = 'none';
        if (actionsEl) actionsEl.style.display = 'none';
      } finally {
        if (loadBtn) loadBtn.disabled = false;
      }
    });

    tablesSelect?.addEventListener('change', () => {
      const table = tablesSelect.value;
      if (table) queryInput.value = `SELECT * FROM "${table}" LIMIT 5000;`;
    });

    loadBtn?.addEventListener('click', async () => {
      const sql = queryInput.value.trim();
      if (!sql) { this.toast('Enter a SQL query.','error'); return; }
      loadBtn.disabled = true;
      loadBtn.textContent = 'Loading…';
      statusEl.textContent = 'Running query…';
      statusEl.className = 'db-status';
      try {
        const rows = DBManager.query(sql);
        if (!rows.length) { this.toast('Query returned 0 rows.','error'); return; }
        const id = this._uid();
        const name = tablesSelect.value ? `DB: ${tablesSelect.value}` : 'DB Query';
        const src = DataManager.addSource(id, name, rows);
        this.state.activeSourceId = id;
        this.saveState();
        this.closeModal('datasource-modal');
        this._renderSidebar();
        this.toast(`"${src.name}" loaded — ${src.rowCount} rows ✅`,'success');
        window.dispatchEvent(new CustomEvent('ds:auto-analyze-source', { detail: { sourceId: id } }));
      } catch (err) {
        this.toast(`Query error: ${err.message}`,'error');
        statusEl.textContent = `Error: ${err.message}`;
        statusEl.className = 'db-status error';
      } finally {
        loadBtn.disabled = false;
        loadBtn.textContent = 'Load as Dataset';
      }
    });
  },

  /* ─────────────────────────────────────────────
     STREAM SOURCE
  ───────────────────────────────────────────── */
  _activeStreams: {},

  _bindStreamSource() {
    let testSocket = null;
    let testSse = null;
    let streamMessages = [];

    const resetTest = () => {
      if (testSocket) { try { testSocket.close(); } catch(e){} testSocket = null; }
      if (testSse) { try { testSse.close(); } catch(e){} testSse = null; }
      streamMessages = [];
      document.getElementById('stream-preview-section').style.display = 'none';
      document.getElementById('confirm-stream-btn').disabled = true;
    };

    document.getElementById('test-stream-btn').addEventListener('click', () => {
      const url = document.getElementById('stream-url').value.trim();
      const type = document.getElementById('stream-type').value;
      const auth = document.getElementById('stream-auth').value.trim();
      const path = document.getElementById('stream-path').value.trim();
      const limit = Number(document.getElementById('stream-buffer-size').value) || 1000;

      if (!url) { this.toast('Enter a Stream URL.', 'error'); return; }

      resetTest();
      const btn = document.getElementById('test-stream-btn');
      btn.textContent = 'Connecting…'; btn.disabled = true;

      const handleMessage = (dataStr) => {
        try {
          const parsed = JSON.parse(dataStr);
          const dataArray = DataManager.parseJSON(JSON.stringify(parsed), path);
          
          if (Array.isArray(dataArray)) {
            dataArray.forEach(item => {
              streamMessages.push(item);
              if (streamMessages.length > 5) streamMessages.shift(); // keep visual preview small
            });
          } else {
            streamMessages.push(parsed);
            if (streamMessages.length > 5) streamMessages.shift();
          }

          if (streamMessages.length > 0) {
            const cols = Object.keys(streamMessages[0] || {});
            document.getElementById('stream-preview-info').innerHTML =
              `⚡ Receiving live stream data... (Previewing last 5 items)`;
            document.getElementById('stream-preview-table').innerHTML =
              `<thead><tr>${cols.map(c=>`<th>${this._esc(c)}</th>`).join('')}</tr></thead>`
              + `<tbody>${streamMessages.map(r=>`<tr>${cols.map(c=>`<td>${this._esc(r[c]??'')}</td>`).join('')}</tr>`).join('')}</tbody>`;
            document.getElementById('stream-preview-section').style.display = 'block';
            document.getElementById('confirm-stream-btn').disabled = false;
          }
        } catch (e) {
          console.warn('Streaming parser error:', e);
        }
      };

      if (type === 'websocket') {
        try {
          // Connect via WebSocket
          testSocket = new WebSocket(url);
          testSocket.onopen = () => {
            this.toast('WebSocket connected! Waiting for data...', 'success');
            btn.textContent = 'Connected';
            btn.disabled = false;
            // Send auth header info if websocket supports query-based tokens
            if (auth) {
              try { testSocket.send(JSON.stringify({ token: auth })); } catch(e){}
            }
          };
          testSocket.onmessage = (e) => handleMessage(e.data);
          testSocket.onerror = (err) => {
            this.toast('WebSocket connection failed.', 'error');
            resetTest();
            btn.textContent = 'Test Connection'; btn.disabled = false;
          };
          testSocket.onclose = () => {
            btn.textContent = 'Test Connection'; btn.disabled = false;
          };
        } catch (e) {
          this.toast('Invalid URL or WebSocket setup error.', 'error');
          btn.textContent = 'Test Connection'; btn.disabled = false;
        }
      } else {
        // SSE (Server-Sent Events)
        try {
          testSse = new EventSource(url);
          testSse.onopen = () => {
            this.toast('SSE connected! Waiting for events...', 'success');
            btn.textContent = 'Connected';
            btn.disabled = false;
          };
          testSse.onmessage = (e) => handleMessage(e.data);
          testSse.onerror = (err) => {
            this.toast('SSE connection failed or closed.', 'error');
            resetTest();
            btn.textContent = 'Test Connection'; btn.disabled = false;
          };
        } catch(e) {
          this.toast('Invalid SSE setup error.', 'error');
          btn.textContent = 'Test Connection'; btn.disabled = false;
        }
      }

      // Self-closing test timeout to prevent infinite hanging connections
      setTimeout(() => {
        if (btn.textContent === 'Connecting…') {
          this.toast('Connection timed out.', 'error');
          resetTest();
          btn.textContent = 'Test Connection'; btn.disabled = false;
        }
      }, 10000);
    });

    document.getElementById('confirm-stream-btn').addEventListener('click', () => {
      const url = document.getElementById('stream-url').value;
      const type = document.getElementById('stream-type').value;
      const auth = document.getElementById('stream-auth').value.trim();
      const path = document.getElementById('stream-path').value.trim();
      const limit = Number(document.getElementById('stream-buffer-size').value) || 1000;
      
      const id = this._uid();
      const name = `Stream: ${decodeURIComponent(url.split('/').filter(Boolean).pop() || 'Live')}`;

      // Initialize dataset in DataManager
      const initialRows = streamMessages.length ? streamMessages.slice() : [];
      const src = DataManager.addSource(id, name, initialRows);
      
      // Stop the test connections
      if (testSocket) { testSocket.close(); testSocket = null; }
      if (testSse) { testSse.close(); testSse = null; }

      // Establish permanent streaming connection
      let activeSocket = null;
      let activeSse = null;
      const buffer = initialRows;

      const appendData = (dataStr) => {
        try {
          const parsed = JSON.parse(dataStr);
          const dataArray = DataManager.parseJSON(JSON.stringify(parsed), path);
          
          if (Array.isArray(dataArray)) {
            dataArray.forEach(item => {
              buffer.push(item);
              if (buffer.length > limit) buffer.shift();
            });
          } else {
            buffer.push(parsed);
            if (buffer.length > limit) buffer.shift();
          }

          // Update DataManager and trigger app rerender
          src.data = buffer;
          src.rowCount = buffer.length;
          
          // Refresh visualizations (throttle/debounce is handled inside ChartEngine, but we call rerender)
          const page = this.getCurrentPage();
          if (page) {
            ChartEngine.rerenderAll(page.widgets, this._activeFilters(page));
          }
        } catch(e) {
          console.warn('Live stream append error:', e);
        }
      };

      if (type === 'websocket') {
        activeSocket = new WebSocket(url);
        activeSocket.onmessage = (e) => appendData(e.data);
        activeSocket.onopen = () => { if (auth) activeSocket.send(JSON.stringify({ token: auth })); };
        this._activeStreams[id] = activeSocket;
      } else {
        activeSse = new EventSource(url);
        activeSse.onmessage = (e) => appendData(e.data);
        this._activeStreams[id] = activeSse;
      }

      this.state.activeSourceId = id;
      this.saveState();
      this.closeModal('datasource-modal');
      this._renderSidebar();
      resetTest();
      this.toast(`Streaming connected successfully to "${src.name}"!`, 'success');
    });
  },


  /* ─────────────────────────────────────────────
     DATA MODEL MODAL (relationships / measures / hierarchies)
  ───────────────────────────────────────────── */
});
