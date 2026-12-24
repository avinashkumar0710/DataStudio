/* ==============================================
   DataStudio — App Controller (app.js)
   ============================================== */
'use strict';

/* ── Client-side Logger (sends events to server /api/log) ── */
const Logger = {
  _queue: [],
  _send(level, message, meta) {
    try {
      const payload = JSON.stringify({ level, message, meta: meta || null });
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/log', new Blob([payload], { type: 'application/json' }));
      } else {
        fetch('/api/log', { method: 'POST', body: payload, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(()=>{});
      }
    } catch (e) { /* logging must never break the app */ }
  },
  info(m, meta)  { this._send('INFO',  m, meta); },
  warn(m, meta)  { this._send('WARN',  m, meta); },
  error(m, meta) { this._send('ERROR', m, meta); },
  action(m, meta){ this._send('ACTION', m, meta); },
  audit(m, meta) { this._send('AUDIT', m, { ...(meta||{}), audit: true }); },
};

// Catch any uncaught client errors and log them
window.addEventListener('error', e => {
  Logger.error('Uncaught error: ' + (e.message || e.error), { file: e.filename, line: e.lineno });
});
window.addEventListener('unhandledrejection', e => {
  Logger.error('Unhandled promise rejection: ' + (e.reason && e.reason.message ? e.reason.message : e.reason));
});

const App = {
  /* ── State ── */
  state: {
    pages:          [],
    currentPageId:  null,
    activeSourceId: null,
    theme:          'dark',
    settings: { aiProvider:'heuristic', aiApiKey:'', defaultWidgetSize:'medium' },
    bookmarks:      [],
  },

  selectedWidgetId: null,
  _previewChart:    null,
  _pendingFile:     null,
  _pendingApi:      null,
  _activeAiApiKey:  '',

  /* ─────────────────────────────────────────────
     BOOT
  ───────────────────────────────────────────── */
  async init() {
    await this._loadState();
    ModelManager.syncFromDataManager();
    AuthManager.init();
    RLSManager.init();
    if (typeof CollabManager !== 'undefined') CollabManager.init();
    this._applyTheme();
    this._renderTabs();
    this._renderPage();
    this._renderSidebar();
    this._bindAll();
    this._bindRefreshEvents();
    this._initPWA();
    Logger.info('App initialised', { page: this.state.currentPageId, sources: (this.state.pages||[]).length });
    // If the URL contains a shared dashboard, load it (overrides local state)
    if (location.hash.includes('dash=')) {
      this._loadFromShareHash();
    }
  },

  /* ─────────────────────────────────────────────
     PWA & DESKTOP FILE ASSOCIATION (_initPWA)
  ───────────────────────────────────────────── */
  _initPWA() {
    // 1. Service Worker registration
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW registration failed:', err));
    }

    // 2. Listen for PWA Desktop App install prompt
    let deferredPrompt;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      const installBtn = document.getElementById('pwa-install-btn');
      if (installBtn) {
        installBtn.style.display = 'inline-flex';
        installBtn.onclick = () => {
          deferredPrompt.prompt();
          deferredPrompt.userChoice.then((choiceResult) => {
            if (choiceResult.outcome === 'accepted') {
              this.toast('DataStudio Desktop App installed! Check your Desktop.', 'success');
              installBtn.style.display = 'none';
            }
            deferredPrompt = null;
          });
        };
      }
    });

    // 3. Handle File Association Launch Queue (Double-clicking .dsbi on Desktop)
    if ('launchQueue' in window && 'files' in LaunchParams.prototype) {
      window.launchQueue.setConsumer(async (launchParams) => {
        if (!launchParams.files || !launchParams.files.length) return;
        for (const fileHandle of launchParams.files) {
          try {
            const file = await fileHandle.getFile();
            const text = await file.text();
            const payload = PersistenceManager.importDashboard(text);
            this._loadDashboard(payload.state, payload.sources);
            this.toast(`Opened "${file.name}" from Desktop ✅`, 'success');
          } catch(e) {
            this.toast(`Could not open file: ${e.message}`, 'error');
          }
        }
      });
    }
  },

  /* ─────────────────────────────────────────────
     PERSISTENCE
  ───────────────────────────────────────────── */
  saveState() {
    try {
      Logger.action('State saved');
      const sanitizedSettings = { ...this.state.settings, aiApiKey: '' };
      const payload = {
        ...this.state,
        settings: sanitizedSettings,
        _sources: DataManager.serialise(),
        _model: ModelManager.serialise(),
        // Include chat sessions for each page
        _chatSessions: PersistenceManager.getAllChatSessions()
      };
      // SHARE-1: persist to IndexedDB (falls back to localStorage internally)
      Storage.set('ds_v2', payload);
      if (typeof CollabManager !== 'undefined') {
        CollabManager.syncDashboardState(payload);
      }
    } catch(e) { console.warn('Save failed:', e); }
  },

  async _loadState() {
    let saved = null;
    try {
      saved = await Storage.get('ds_v2');
    } catch(e) { console.warn('Load state failed:', e); }

    if (saved) {
      try {
        if (saved._sources) { DataManager.restore(saved._sources); delete saved._sources; }
        if (saved._model)  { ModelManager.restore(saved._model); delete saved._model; }
        this.state = { ...this.state, ...saved };
        if (this.state.settings) this.state.settings.aiApiKey = '';
        this._activeAiApiKey = '';

        const vault = typeof SecretsVault !== 'undefined' ? SecretsVault : globalThis.SecretsVault;
        if (vault && typeof vault.getSecret === 'function') {
          const key = await vault.getSecret('data_studio_ai_key');
          if (key) this._activeAiApiKey = String(key);
        }

        // Restore chat sessions for each page
        const chatSessions = PersistenceManager.getAllChatSessions();
        this.state.pages.forEach(page => {
          if (chatSessions[page.id]) {
            page.chatSession = chatSessions[page.id];
          }
        });
      } catch(e) { console.warn('State parse failed:', e); }
    }

    if (!this.state.bookmarks) this.state.bookmarks = [];
    if (!this.state.pages.length) this._addPage(false);
    if (!this.state.currentPageId) this.state.currentPageId = this.state.pages[0].id;

    // Pre-populate default bookmark if none exists yet
    if (!this.state.bookmarks.length && this.state.currentPageId) {
      const page = this.getCurrentPage();
      this.state.bookmarks.push({
        id: 'bm_default',
        name: '📌 Default View',
        pageId: this.state.currentPageId,
        filters: JSON.parse(JSON.stringify(page?.filters || [])),
        crossFilters: JSON.parse(JSON.stringify(page?.crossFilters || [])),
        activeSourceId: this.state.activeSourceId,
        createdAt: Date.now()
      });
    }

    this._renderBookmarkBar();
  },

  _saveDashboard() {
    if (PersistenceManager.exportDashboard(this.state, DataManager)) {
      this.toast('Dashboard exported successfully.','success');
    } else {
      this.toast('Failed to export dashboard.','error');
    }
  },

  _loadDashboard(state, sources) {
    try {
      DataManager.restore(sources);
      this.state = { ...this.state, ...state };
      if (!this.state.bookmarks) this.state.bookmarks = [];
      this._renderTabs();
      this._renderPage();
      this._renderSidebar();
      this._renderBookmarkBar();
      this.toast('Dashboard imported successfully.','success');
    } catch(e) {
      console.error('Load dashboard failed:', e);
      this.toast('Failed to import dashboard.','error');
    }
  },

  /* ─────────────────────────────────────────────
     SHARE
  ───────────────────────────────────────────── */
  _uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2,6); },


  _renderSidebar() {
    this._renderSources();
    this._renderFields();
    this._renderFilters();
    this._renderVizPanel();
    this._renderModel();
  },

  _renderSources() {
    const list    = document.getElementById('datasource-list');
    const sources = Object.values(DataManager.sources);
    if (!sources.length) { list.innerHTML='<div class="sidebar-empty">No data loaded yet</div>'; return; }
    list.innerHTML = sources.map(s=>`
      <div class="datasource-item ${s.id===this.state.activeSourceId?'active':''}" data-sid="${this._esc(s.id)}">
        <span class="ds-icon">${String(s.name).toLowerCase().includes('api')||String(s.name).toLowerCase().includes('http')?'🌐':'📄'}</span>
        <div class="ds-info">
          <div class="ds-name" title="${this._esc(s.name)}">${this._esc(s.name)}</div>
          <div class="ds-meta">${Number(s.rowCount).toLocaleString()} rows · ${(s.columns||[]).length} cols</div>
        </div>
        <div class="ds-actions">
          <button class="ds-view" data-view-src="${this._esc(s.id)}" title="Open data in table view">👁</button>
          <button class="ds-delete" data-del-src="${this._esc(s.id)}" title="Remove source">✕</button>
        </div>
      </div>
    `).join('');
  },

  _renderFields() {
    const list  = document.getElementById('field-list');
    const badge = document.getElementById('field-count');
    const src   = DataManager.getSource(this.state.activeSourceId);
    if (!src) { list.innerHTML='<div class="sidebar-empty">Select a data source</div>'; badge.textContent='0'; return; }
    badge.textContent = src.columns.length;
    list.innerHTML = src.columns.map(col=>{
      const t   = src.types[col];
      const cls = t==='number'?'fb-number':t==='date'?'fb-date':'fb-string';
      const lbl = t==='number'?'123':t==='date'?'DATE':'ABC';
      return `<div class="field-item"><span class="field-badge ${cls}">${lbl}</span><span class="field-name" title="${this._esc(col)}">${this._esc(col)}</span></div>`;
    }).join('');
  },
  _setActiveSource(id) {
    Logger.action('Active source changed', { id });
    this.state.activeSourceId = id;
    this.saveState();
    this._renderSidebar();
  },

  _removeSource(id) {
    Logger.action('Data source removed', { id });
    if (this._activeStreams && this._activeStreams[id]) {
      try { this._activeStreams[id].close?.(); } catch (e) {}
      delete this._activeStreams[id];
    }
    DataManager.deleteSource(id);
    if (this.state.activeSourceId === id) {
      const remaining = Object.keys(DataManager.sources);
      this.state.activeSourceId = remaining[0] || null;
    }
    this.saveState();
    this._renderSidebar();
    this.toast('Data source removed.','info');
  },

  /* ─────────────────────────────────────────────
     FILTERS
  ───────────────────────────────────────────── */
  _toggleTheme() {
    this.state.theme = this.state.theme === 'dark' ? 'light' : 'dark';
    Logger.action('Theme toggled', { theme: this.state.theme });
    this._applyTheme();
    this.saveState();
    const page = this.getCurrentPage();
    if (page) setTimeout(() => ChartEngine.rerenderAll(page.widgets, this._activeFilters(page)), 150);
  },
  _applyTheme() { document.documentElement.setAttribute('data-theme', this.state.theme); },

  /* ─────────────────────────────────────────────
     MODAL HELPERS
  ───────────────────────────────────────────── */
  closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    // Slide-out animation for slide-right modals, then hide
    if (el.classList.contains('slide-right')) {
      el.classList.add('closing');
      el.classList.remove('open');
      setTimeout(() => el.classList.remove('closing'), 300);
    } else {
      el.classList.remove('open');
    }
    if (id === 'widget-modal' && this._previewChart) {
      try{this._previewChart.destroy();}catch(e){} this._previewChart = null;
    }
  },
  openModal(id) { document.getElementById(id)?.classList.add('open'); },

  /* ─────────────────────────────────────────────
     DATA TABLE VIEW (Excel-like)
  ───────────────────────────────────────────── */
  showContextMenu(x, y, widgetId) {
    this.selectedWidgetId = widgetId;
    const menu = document.getElementById('context-menu');
    menu.classList.add('visible');
    menu.style.left = `${Math.min(x, window.innerWidth-185)}px`;
    menu.style.top  = `${Math.min(y, window.innerHeight-130)}px`;
  },
  hideContextMenu() { document.getElementById('context-menu')?.classList.remove('visible'); },

  /* ─────────────────────────────────────────────
     TOAST
  ───────────────────────────────────────────── */
  toast(msg, type = 'info') {
    const c = document.getElementById('toast-container');
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    t.textContent = msg;
    c.appendChild(t);
    setTimeout(() => {
      t.style.cssText = 'opacity:0;transform:translateX(16px);transition:0.28s ease';
      setTimeout(() => t.remove(), 300);
    }, 3200);
  },

  /* ─────────────────────────────────────────────
     HTML ESCAPE
  ───────────────────────────────────────────── */
  /**
   * Escape a value for interpolation into HTML text or a quoted attribute.
   * Covers & < > " ' so a payload cannot break out of an attribute or open a
   * tag. Use this on EVERY untrusted value before assigning innerHTML --
   * source names, column names, filter values, bookmark names, chat text and
   * anything arriving from a share/import payload.
   */
  _esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  /* ─────────────────────────────────────────────
     BIND ALL EVENTS
  ───────────────────────────────────────────── */
  _bindAll() {
    /* Page tabs */
    document.getElementById('page-tabs').addEventListener('click', e => {
      const close = e.target.closest('[data-close-page]');
      if (close) { e.stopPropagation(); this._deletePage(close.dataset.closePage); return; }
      const tab = e.target.closest('.page-tab');
      if (tab) this._switchPage(tab.dataset.pageId);
    });
    document.getElementById('page-tabs').addEventListener('dblclick', e => {
      const tab = e.target.closest('.page-tab');
      if (!tab) return;
      const id   = tab.dataset.pageId;
      const page = this.state.pages.find(p=>p.id===id);
      const name = prompt('Rename page:', page?.name||'Page');
      if (name) this._renamePage(id, name);
    });
    document.getElementById('add-page-btn').addEventListener('click', () => this._addPage());

    /* Header buttons */
    document.getElementById('toggle-sidebar-btn')?.addEventListener('click', () => {
      const sidebar = document.getElementById('sidebar');
      if (!sidebar) return;
      sidebar.classList.toggle('collapsed');
      const isCollapsed = sidebar.classList.contains('collapsed');
      document.getElementById('toggle-sidebar-btn').classList.toggle('accent-btn', isCollapsed);
      this.toast(isCollapsed ? 'Left panel hidden.' : 'Left panel shown.', 'info');
    });
    document.getElementById('add-datasource-btn').addEventListener('click', () => this.openModal('datasource-modal'));
    document.getElementById('sidebar-add-ds-btn').addEventListener('click', () => this.openModal('datasource-modal'));
    document.getElementById('add-widget-btn').addEventListener('click', () => {
      if (!Object.keys(DataManager.sources).length) { this.toast('Add a data source first.','error'); return; }
      this.openWidgetModal();
    });
    document.getElementById('insights-btn').addEventListener('click', () => this._openInsights());
    window.addEventListener('storage', async (e) => {
      if (e.key === 'ds_v2' || e.key === 'ds_v2_meta') {
        await this._loadState();
        this._renderTabs();
        this._renderPage();
        this._renderSidebar();
      }
      /* Live lock/unlock sync across tabs */
      if (e.key === 'ds_lock' || e.key === 'ds_lock_event') {
        const isLocked = await SecretsVault.isLocked();
        /* Update badge + button wherever they are (even if Settings modal is closed) */
        const lockBtn   = document.getElementById('lock-report-btn');
        const lockBadge = document.getElementById('lock-status-badge');
        if (lockBtn) {
          if (isLocked) {
            lockBtn.textContent = '🔓 Remove / Clear Report Lock';
            lockBtn.className   = 'btn-danger';
            if (lockBadge) lockBadge.innerHTML = '🔒 Status: <span style="color:var(--danger)">Passphrase Lock Active</span>';
          } else {
            lockBtn.textContent = '🔒 Set Passphrase Lock';
            lockBtn.className   = 'btn-secondary';
            if (lockBadge) lockBadge.innerHTML = '🔓 Status: <span style="color:var(--success)">Report is Public (No Lock)</span>';
          }
        }
        /* If another tab just removed the lock, clear session flag so we don't prompt on reload */
        if (!isLocked) {
          sessionStorage.removeItem('ds_session_unlocked');
        }
        /* If another tab just locked the report and we haven't unlocked this session, prompt */
        if (isLocked && !sessionStorage.getItem('ds_session_unlocked')) {
          const p = prompt('This report was just locked from another tab. Enter the passphrase to continue:');
          const ok = p && await SecretsVault.unlockDashboard(p);
          if (!ok) {
            document.body.innerHTML = '<div style="display:flex;height:100vh;align-items:center;justify-content:center;font-family:Inter;color:#a0aec0">🔒 Report locked — incorrect passphrase.</div>';
            return;
          }
          sessionStorage.setItem('ds_session_unlocked', '1');
        }
      }
    });

    document.getElementById('chat-btn').addEventListener('click', () => this.openChatModal());
    document.getElementById('share-btn').addEventListener('click', () => this.openShareModal());
    document.getElementById('export-btn').addEventListener('click', () => this.openModal('export-modal'));
    document.getElementById('bookmark-btn').addEventListener('click', () => this._openBookmarkModal());
    this._bindBookmarks();
    this._bindPresentation();
    document.getElementById('theme-btn').addEventListener('click', () => this._toggleTheme());
    document.getElementById('model-btn').addEventListener('click', () => this.openModelModal());
    document.getElementById('open-model-btn').addEventListener('click', () => this.openModelModal());
    document.getElementById('connections-btn')?.addEventListener('click', () => this._openConnectionsModal());
    document.getElementById('refresh-btn')?.addEventListener('click', () => this._openRefreshModal());
    document.getElementById('auto-arrange-btn')?.addEventListener('click', () => this._autoArrangeWidgets());
    /* File Menu Dropdown */
    const fileMenuBtn = document.getElementById('file-menu-btn');
    const fileDropdown = document.getElementById('file-menu-dropdown');
    if (fileMenuBtn && fileDropdown) {
      fileMenuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isHidden = fileDropdown.style.display === 'none' || !fileDropdown.style.display;
        fileDropdown.style.display = isHidden ? 'block' : 'none';
      });
      fileDropdown.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.target.closest('.ctx-btn')) {
          fileDropdown.style.display = 'none';
        }
      });
      document.addEventListener('click', () => {
        if (fileDropdown) fileDropdown.style.display = 'none';
      });
    }

    document.getElementById('publish-btn')?.addEventListener('click', () => this.openPublishModal());
    document.getElementById('auth-btn')?.addEventListener('click', () => this.openModal('auth-modal'));
    document.getElementById('google-popup-signin-btn')?.addEventListener('click', () => AuthManager.loginWithGooglePopup());
    document.getElementById('save-google-client-id-btn')?.addEventListener('click', () => {
      const val = document.getElementById('google-client-id-input')?.value.trim();
      if (val) {
        localStorage.setItem('ds_google_client_id', val);
        AuthManager.initGoogleSDK();
        this.toast('Google OAuth Client ID saved! ✅', 'success');
      }
    });
    document.getElementById('settings-auth-btn')?.addEventListener('click', () => {
      this.closeModal('settings-modal');
      this.openModal('auth-modal');
    });
    document.getElementById('settings-signout-btn')?.addEventListener('click', () => {
      AuthManager.logout();
      this.closeModal('settings-modal');
    });
    document.getElementById('demo-signin-btn')?.addEventListener('click', () => {
      const name = document.getElementById('demo-user-name')?.value.trim();
      const email = document.getElementById('demo-user-email')?.value.trim();
      AuthManager.loginDemo(name, email);
    });
    document.getElementById('save-dashboard-btn').addEventListener('click', () => this._saveDashboard());
    document.getElementById('load-dashboard-btn').addEventListener('click', () => this.openModal('load-dashboard-modal'));
    document.getElementById('settings-btn').addEventListener('click', () => this._openSettings());


    /* Chat modal events */
    document.getElementById('chat-modal').addEventListener('click', e => {
      if (e.target.classList.contains('modal-close') || e.target.classList.contains('modal-overlay')) {
        this.closeChatModal();
      }
    });
    document.getElementById('chat-send-btn').addEventListener('click', () => this.sendChatMessage());
    document.getElementById('chat-input').addEventListener('keypress', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.sendChatMessage();
      }
    });
    document.getElementById('chat-input').addEventListener('input', function() {
      this.style.height = 'auto';
      this.style.height = Math.min(this.scrollHeight, 120) + 'px';
    });

    /* Empty state */
    document.getElementById('empty-upload-btn').addEventListener('click', () => this.openModal('datasource-modal'));
    document.getElementById('empty-sample-btn').addEventListener('click', () => {
      this.openModal('datasource-modal');
      setTimeout(() => document.querySelector('[data-tab="sample"]')?.click(), 50);
    });

    /* Datasource list clicks */
    document.getElementById('datasource-list').addEventListener('click', e => {
      const del = e.target.closest('[data-del-src]');
      if (del) { this._removeSource(del.dataset.delSrc); return; }
      const viewBtn = e.target.closest('[data-view-src]');
      if (viewBtn) { this.openDataModal(viewBtn.dataset.viewSrc); return; }
      const item = e.target.closest('[data-sid]');
      if (item) this._setActiveSource(item.dataset.sid);
    });

    /* Filter list */
    document.getElementById('filter-list').addEventListener('click', e => {
      const delBtn = e.target.closest('[data-del-filter]');
      if (delBtn) this._removeFilter(Number(delBtn.dataset.delFilter));
      const editBtn = e.target.closest('[data-edit-filter]');
      if (editBtn) this.openFilterModal(Number(editBtn.dataset.editFilter));
    });
    document.getElementById('add-filter-btn').addEventListener('click', () => {
      this.openFilterModal(null);
    });
    document.getElementById('confirm-filter-btn').addEventListener('click', () => {
      const col = document.getElementById('filter-column-select').value;
      const op  = document.getElementById('filter-operator-select').value;
      const val = document.getElementById('filter-value-input').value.trim();
      if (!col || !val) { this.toast('Fill all filter fields.','error'); return; }
      const editIdx = document.getElementById('filter-modal').dataset.editIndex;
      if (editIdx !== undefined && editIdx !== '') {
        this._editFilter(Number(editIdx), col, op, val);
      } else {
        this._addFilter(col, op, val);
      }
      this.closeModal('filter-modal');
    });

    /* Load dashboard modal */
    document.getElementById('load-dashboard-input').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = (evt) => {
          try {
            const data = PersistenceManager.importDashboard(evt.target.result);
            document.getElementById('load-dashboard-status').innerHTML = 
              `✅ <strong>${this._esc(file.name)}</strong> ready to import`;
            document.getElementById('confirm-load-dashboard-btn').disabled = false;
            document.getElementById('load-dashboard-modal').dataset.pendingData = JSON.stringify(data);
          } catch(err) {
            document.getElementById('load-dashboard-status').innerHTML = 
              `❌ Error: ${this._esc(err.message)}`;
            document.getElementById('confirm-load-dashboard-btn').disabled = true;
          }
        };
        reader.onerror = () => {
          document.getElementById('load-dashboard-status').innerHTML = '❌ Failed to read file';
          document.getElementById('confirm-load-dashboard-btn').disabled = true;
        };
        reader.readAsText(file);
      }
    });

    document.getElementById('confirm-load-dashboard-btn').addEventListener('click', () => {
      const modal = document.getElementById('load-dashboard-modal');
      const dataStr = modal.dataset.pendingData;
      if (!dataStr) { this.toast('No file selected.','error'); return; }
      try {
        const data = JSON.parse(dataStr);
        this._loadDashboard(data.state, data.sources);
        this.closeModal('load-dashboard-modal');
        document.getElementById('load-dashboard-input').value = '';
        document.getElementById('load-dashboard-status').innerHTML = '';
        document.getElementById('confirm-load-dashboard-btn').disabled = true;
      } catch(err) {
        this.toast('Failed to load dashboard.','error');
        console.error('Load failed:', err);
      }
    });

    /* Modal close buttons */
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => this.closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-overlay').forEach(ov => {
      ov.addEventListener('click', e => { if (e.target === ov) this.closeModal(ov.id); });
    });

    /* Data source modal — tab switching */
    document.querySelectorAll('.src-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.src-tab').forEach(t=>t.classList.remove('active'));
        document.querySelectorAll('.src-tab-content').forEach(c=>c.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById(`tab-${tab.dataset.tab}`)?.classList.add('active');
      });
    });

    /* File upload */
    this._bindFileUpload();

    /* REST API */
    this._bindAPISource();

    /* Database (SQLite) */
    this._bindDBSource();

     /* Model modal */
     this._bindModelModal();
 
     /* Streaming Source */
     this._bindStreamSource();

    /* Sample data */
    document.querySelectorAll('[data-sample]').forEach(btn => {
      if (!btn.dataset.sample) return;
      btn.addEventListener('click', () => {
        const ds = DataManager.getSampleData(btn.dataset.sample);
        if (!ds) return;
        const id  = this._uid();
        const src = DataManager.addSource(id, ds.name, ds.rows);
        this.state.activeSourceId = id;
        this.saveState();
        this.closeModal('datasource-modal');
        this._renderSidebar();
        this.toast(`"${src.name}" loaded — ${src.rowCount} rows ✅`,'success');
        window.dispatchEvent(new CustomEvent('ds:auto-analyze-source', { detail: { sourceId: id } }));
      });
    });

    /* Export */
    document.getElementById('export-pdf-btn').addEventListener('click', () => { ExportManager.pdf(); this.closeModal('export-modal'); });
    document.getElementById('export-png-btn').addEventListener('click', () => { ExportManager.image(); this.closeModal('export-modal'); });
    document.getElementById('export-csv-btn').addEventListener('click', () => { ExportManager.csv(this.state.activeSourceId); this.closeModal('export-modal'); });
    document.getElementById('export-xlsx-btn').addEventListener('click', () => { ExportManager.xlsx(this.state.activeSourceId); this.closeModal('export-modal'); });
    document.getElementById('export-pptx-btn')?.addEventListener('click', () => { ExportManager.pptx(this.state.pages, DataManager); this.closeModal('export-modal'); });

    /* Share */
    document.getElementById('generate-share-link-btn').addEventListener('click', () => this.generateShareLink());
    document.getElementById('copy-share-link-btn').addEventListener('click', () => {
      const input = document.getElementById('share-link-input');
      if (!input || !input.value) { this.toast('Generate a link first.','error'); return; }
      input.select();
      navigator.clipboard?.writeText(input.value).then(
        () => this.toast('Link copied to clipboard.','success'),
        () => { document.execCommand('copy'); this.toast('Link copied.','success'); }
      );
    });

    /* Publish */
    document.getElementById('confirm-publish-btn')?.addEventListener('click', () => this.publishDashboard());
    document.getElementById('copy-publish-link-btn')?.addEventListener('click', () => {
      const input = document.getElementById('publish-link-input');
      if (!input || !input.value) { this.toast('Publish the dashboard first.','error'); return; }
      input.select();
      navigator.clipboard?.writeText(input.value).then(
        () => this.toast('Published URL copied to clipboard.','success'),
        () => { document.execCommand('copy'); this.toast('Published URL copied.','success'); }
      );
    });

    /* Connections Modal Events */
    document.getElementById('conn-save-btn')?.addEventListener('click', async () => {
      const name = document.getElementById('conn-name').value.trim();
      const type = document.getElementById('conn-type').value;
      const endpoint = document.getElementById('conn-endpoint').value.trim();
      const auth = document.getElementById('conn-auth').value.trim();

      if (!name || !endpoint) {
        this.toast('Connection name and endpoint are required.', 'error');
        return;
      }

      if (!SecretsVault.isUnlocked()) {
        this.toast('Unlock your Secrets Vault first.', 'error');
        return;
      }

      try {
        const stored = await SecretsVault.getSecret('saved_connections');
        const conns = stored ? JSON.parse(stored) : [];
        conns.push({ name, type, endpoint, auth });
        await SecretsVault.setSecret('saved_connections', JSON.stringify(conns));
        this.toast('Connection saved successfully!', 'success');
        
        // Reset fields
        document.getElementById('conn-name').value = '';
        document.getElementById('conn-endpoint').value = '';
        document.getElementById('conn-auth').value = '';
        
        this._renderConnections();
      } catch(e) {
        this.toast('Failed to save connection: ' + e.message, 'error');
      }
    });

    /* Settings */
    document.getElementById('ai-provider-select').addEventListener('change', e => {
      document.getElementById('ai-key-group').style.display = e.target.value==='heuristic'?'none':'block';
    });
    document.getElementById('save-settings-btn').addEventListener('click', async () => {
      this.state.settings.aiProvider         = document.getElementById('ai-provider-select').value;
      this.state.settings.defaultWidgetSize  = document.getElementById('default-widget-size').value;
      await this._saveAiApiKey(document.getElementById('ai-api-key-input').value);
      this.state.settings.aiApiKey = '';
      this.saveState();
      this.closeModal('settings-modal');
      this.toast('Settings saved.','success');
    });

    /* SEC-6 / SEC-3: vault + report lock */
    document.getElementById('open-vault-btn')?.addEventListener('click', () => this._openVault());
    document.getElementById('lock-report-btn')?.addEventListener('click', () => this._lockReport());
    this._bindVault();

    /* Workspaces, Collaboration & Server Audit Modal */
    const getSessionToken = () => localStorage.getItem('ds_session_token') || '';
    const authHeaders = () => {
      const token = getSessionToken();
      return token ? { Authorization: `Bearer ${token}` } : {};
    };
    const updateCollabStatus = () => {
      const statusEl = document.getElementById('collab-room-status');
      const room = (typeof CollabManager !== 'undefined' && CollabManager.roomId) ? CollabManager.roomId : 'default_workspace';
      if (statusEl) statusEl.textContent = `Connected room: ${room}`;
    };
    const loadWorkspaces = async () => {
      const statusEl = document.getElementById('ws-status');
      const listEl = document.getElementById('ws-list');
      if (!statusEl || !listEl) return;
      if (!getSessionToken()) {
        statusEl.textContent = 'Sign in (top-right account menu) to manage server workspaces.';
        listEl.innerHTML = '';
        return;
      }
      statusEl.textContent = 'Loading workspaces...';
      try {
        const res = await fetch('/api/workspaces', { headers: authHeaders() });
        if (res.status === 401) {
          statusEl.textContent = 'Sign in (top-right account menu) to manage server workspaces.';
          listEl.innerHTML = '';
          return;
        }
        const json = await res.json();
        if (!res.ok || !json.ok) {
          statusEl.textContent = json.error || 'Could not load workspaces.';
          listEl.innerHTML = '';
          return;
        }
        const items = Array.isArray(json.workspaces) ? json.workspaces : [];
        statusEl.textContent = `${items.length} workspace(s) available.`;
        listEl.innerHTML = items.length
          ? items.map(ws => {
              const count = Array.isArray(ws.members) ? ws.members.length : 0;
              return `
                <div class="model-item">
                  <span class="model-item-text">
                    <strong>${this._esc(ws.name)}</strong>
                    <span class="model-expr">Owner: ${this._esc(ws.owner)} · ${count} member(s)</span>
                  </span>
                  <div style="display:flex;gap:6px;">
                    <button class="btn-secondary" style="padding:3px 8px;font-size:0.75rem;" data-ws-member="${this._esc(ws.id)}">+ Member</button>
                    <button class="btn-secondary" style="padding:3px 8px;font-size:0.75rem;" data-ws-share="${this._esc(ws.id)}">Share Link</button>
                  </div>
                </div>`;
            }).join('')
          : '<div class="sidebar-empty">No workspaces yet. Create one above.</div>';
      } catch (e) {
        statusEl.textContent = `Error loading workspaces: ${e.message}`;
      }
    };
    const loadAudit = async () => {
      const statusEl = document.getElementById('audit-status');
      const listEl = document.getElementById('audit-list');
      if (!statusEl || !listEl) return;
      if (!getSessionToken()) {
        statusEl.textContent = 'Sign in (top-right account menu) to inspect the server audit trail.';
        listEl.innerHTML = '';
        return;
      }
      const curRole = (typeof AuthManager !== 'undefined' && AuthManager.getUser && AuthManager.getUser()?.role) || '';
      if (curRole && curRole !== 'owner') {
        statusEl.textContent = `Owner role required to view the server audit trail (current role: ${curRole}; demo sign-in defaults to editor unless configured via DATASTUDIO_ADMIN_EMAILS).`;
        listEl.innerHTML = '';
        return;
      }
      statusEl.textContent = 'Loading audit log...';
      try {
        const res = await fetch('/api/audit', { headers: authHeaders() });
        if (res.status === 401) {
          statusEl.textContent = 'Sign in to inspect the server audit trail.';
          listEl.innerHTML = '';
          return;
        }
        if (res.status === 403) {
          statusEl.textContent = 'Owner role required to view the server audit trail (demo sign-in defaults to editor unless configured via DATASTUDIO_ADMIN_EMAILS).';
          listEl.innerHTML = '';
          return;
        }
        const json = await res.json();
        if (!res.ok || !json.ok) {
          statusEl.textContent = json.error || 'Could not load audit trail.';
          listEl.innerHTML = '';
          return;
        }
        const entries = Array.isArray(json.entries) ? json.entries : [];
        statusEl.textContent = `Showing ${entries.length} recent audit entry(ies).`;
        listEl.innerHTML = entries.length
          ? entries.map(entry => {
              const ts = entry.timestamp || entry.time || entry.at || '';
              const ev = entry.message || entry.action || entry.event || entry.type || 'AUDIT';
              const actor = entry.actor || entry.userId || entry.email || '';
              return `
                <div class="model-item">
                  <span class="model-item-text">
                    <strong>${this._esc(ev)}</strong>
                    <span class="model-expr">${this._esc(ts)}${actor ? ' · ' + this._esc(actor) : ''}</span>
                  </span>
                </div>`;
            }).join('')
          : '<div class="sidebar-empty">No audit entries recorded yet.</div>';
      } catch (e) {
        statusEl.textContent = `Error loading audit log: ${e.message}`;
      }
    };
    const loadRefreshJobs = async () => {
      const statusEl = document.getElementById('rj-status');
      const listEl = document.getElementById('rj-list');
      if (!statusEl || !listEl) return;
      if (!getSessionToken()) {
        statusEl.textContent = 'Sign in (top-right account menu) to view and schedule server refresh jobs.';
        listEl.innerHTML = '';
        return;
      }
      statusEl.textContent = 'Loading refresh jobs...';
      try {
        const res = await fetch('/api/refresh/jobs', { headers: authHeaders() });
        if (res.status === 401) {
          statusEl.textContent = 'Sign in to view server refresh jobs.';
          listEl.innerHTML = '';
          return;
        }
        const json = await res.json();
        if (!res.ok || !json.ok) {
          statusEl.textContent = json.error || 'Could not load refresh jobs.';
          listEl.innerHTML = '';
          return;
        }
        const jobs = Array.isArray(json.jobs) ? json.jobs : [];
        statusEl.textContent = `${jobs.length} scheduled job(s).`;
        listEl.innerHTML = jobs.length
          ? jobs.map(j => {
              const sec = Math.max(1, Math.round(Number(j.intervalMs || 0) / 1000));
              const mode = j.incremental ? 'Incremental' : 'Full';
              const st = j.status || (j.enabled ? 'scheduled' : 'paused');
              const rowsTxt = j.lastRowCount !== undefined ? ` · ${j.lastRowCount} rows` : '';
              return `
                <div class="model-item">
                  <span class="model-item-text">
                    <strong>${this._esc(j.sourceId)}</strong>
                    <span class="model-expr">Every ${sec}s · ${mode} · ${this._esc(st)}${rowsTxt}</span>
                  </span>
                  <button class="btn-secondary" style="padding:3px 8px;font-size:0.75rem;" data-rj-run="${this._esc(j.id)}">▶ Run Now</button>
                </div>`;
            }).join('')
          : '<div class="sidebar-empty">No refresh jobs scheduled yet.</div>';
      } catch (e) {
        statusEl.textContent = `Error loading refresh jobs: ${e.message}`;
      }
    };
    const loadUsage = async () => {
      const statusEl = document.getElementById('usage-status');
      const summaryEl = document.getElementById('usage-summary');
      if (!statusEl || !summaryEl) return;
      if (!getSessionToken()) {
        statusEl.textContent = 'Sign in (top-right account menu) to view server usage analytics.';
        summaryEl.innerHTML = '';
        return;
      }
      statusEl.textContent = 'Loading usage metrics...';
      try {
        const res = await fetch('/api/usage', { headers: authHeaders() });
        const json = await res.json();
        if (!res.ok || !json.ok || !json.metrics) {
          statusEl.textContent = json.error || 'Could not load usage metrics.';
          summaryEl.innerHTML = '';
          return;
        }
        const m = json.metrics;
        statusEl.textContent = m.lastUpdatedAt ? `Updated: ${m.lastUpdatedAt}` : 'Live server usage summary';
        const rows = [
          ['Published Reports', m.publishedReportCount ?? 0],
          ['Publishes', m.publishes ?? 0],
          ['Published Report Views', m.reportViews ?? 0],
          ['Server Dataset Queries (RLS)', m.datasetQueries ?? 0],
          ['SQL Proxy Queries', m.dbQueries ?? 0],
          ['OAuth2 Token Exchanges', m.oauthExchanges ?? 0],
          ['Scheduled Refresh Runs', m.refreshRuns ?? 0],
          ['Workspaces / Active Rooms', `${m.workspaceCount ?? 0} / ${m.activeRooms ?? 0}`],
          ['Subscriptions', m.subscriptionCount ?? 0]
        ];
        summaryEl.innerHTML = rows.map(([k, v]) =>
          `<div class="model-item"><span class="model-item-text"><strong>${this._esc(k)}</strong></span><span class="model-expr">${this._esc(v)}</span></div>`
        ).join('');
      } catch (e) {
        statusEl.textContent = `Error loading usage metrics: ${e.message}`;
      }
    };
    const loadSubscriptions = async () => {
      const statusEl = document.getElementById('sub-status');
      const listEl = document.getElementById('sub-list');
      if (!statusEl || !listEl) return;
      if (!getSessionToken()) {
        statusEl.textContent = 'Sign in (top-right account menu) to manage report subscriptions.';
        listEl.innerHTML = '';
        return;
      }
      statusEl.textContent = 'Loading subscriptions...';
      try {
        const res = await fetch('/api/subscriptions', { headers: authHeaders() });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          statusEl.textContent = json.error || 'Could not load subscriptions.';
          listEl.innerHTML = '';
          return;
        }
        const subs = Array.isArray(json.subscriptions) ? json.subscriptions : [];
        statusEl.textContent = `${subs.length} active subscription(s).`;
        listEl.innerHTML = subs.length
          ? subs.map(s => `
              <div class="model-item">
                <span class="model-item-text">
                  <strong>${this._esc(s.reportId)}</strong> → ${this._esc(s.recipient)}
                  <span class="model-expr">${this._esc(s.channel)} · ${this._esc(s.cadence)}${s.lastSentAt ? ' · sent ' + this._esc(s.lastSentAt) : ''}</span>
                </span>
                <div style="display:flex;gap:6px;">
                  <button class="btn-secondary" style="padding:3px 8px;font-size:0.75rem;" data-sub-dispatch="${this._esc(s.id)}">▶ Send Now</button>
                  <button class="model-item-del" data-sub-del="${this._esc(s.id)}" title="Delete">✕</button>
                </div>
              </div>`).join('')
          : '<div class="sidebar-empty">No subscriptions configured yet.</div>';
      } catch (e) {
        statusEl.textContent = `Error loading subscriptions: ${e.message}`;
      }
    };

    document.querySelectorAll('#workspace-modal .ws-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('#workspace-modal .ws-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('#workspace-modal .ws-tab-content').forEach(c => c.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById('wstab-' + tab.dataset.wstab)?.classList.add('active');
        if (tab.dataset.wstab === 'workspaces') loadWorkspaces();
        if (tab.dataset.wstab === 'audit') loadAudit();
        if (tab.dataset.wstab === 'refresh') {
          const rjSrc = document.getElementById('rj-source');
          if (rjSrc && !rjSrc.value.trim() && this.state.activeSourceId) {
            const activeSrc = DataManager.getSource(this.state.activeSourceId);
            if (activeSrc) rjSrc.value = activeSrc.name;
          }
          loadRefreshJobs();
        }
        if (tab.dataset.wstab === 'usage') loadUsage();
        if (tab.dataset.wstab === 'subscriptions') loadSubscriptions();
      });
    });

    document.getElementById('mobile-layout-btn')?.addEventListener('click', () => {
      const dd = document.getElementById('file-menu-dropdown');
      if (dd) dd.style.display = 'none';
      const canvasArea = document.getElementById('canvas-area');
      const enabled = canvasArea ? canvasArea.classList.toggle('mobile-preview') : false;
      this._renderPage();
      this.toast(enabled ? 'Mobile Layout Builder enabled (410px frame)' : 'Desktop Canvas restored', 'info');
    });

    document.getElementById('workspace-collab-btn')?.addEventListener('click', () => {
      const dd = document.getElementById('file-menu-dropdown');
      if (dd) dd.style.display = 'none';
      const roomInput = document.getElementById('collab-room-input');
      if (roomInput) {
        roomInput.value = (typeof CollabManager !== 'undefined' && CollabManager.roomId) ? CollabManager.roomId : 'default_workspace';
      }
      updateCollabStatus();
      this.openModal('workspace-modal');
      loadWorkspaces();
    });

    document.getElementById('collab-join-btn')?.addEventListener('click', () => {
      const room = document.getElementById('collab-room-input')?.value.trim() || '';
      if (!room) { this.toast('Enter a room ID.', 'error'); return; }
      if (typeof CollabManager !== 'undefined') CollabManager.joinRoom(room);
      updateCollabStatus();
    });

    document.getElementById('ws-create-btn')?.addEventListener('click', async () => {
      const nameInput = document.getElementById('ws-name-input');
      const name = nameInput?.value.trim() || '';
      if (!name) { this.toast('Workspace name is required.', 'error'); return; }
      if (!getSessionToken()) { this.toast('Sign in first to create a workspace.', 'error'); return; }
      try {
        const res = await fetch('/api/workspaces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ name })
        });
        const json = await res.json();
        if (!res.ok || !json.ok) { this.toast(json.error || 'Create failed.', 'error'); return; }
        if (nameInput) nameInput.value = '';
        this.toast('Workspace created.', 'success');
        loadWorkspaces();
      } catch (e) {
        this.toast(`Create failed: ${e.message}`, 'error');
      }
    });

    document.getElementById('ws-refresh-btn')?.addEventListener('click', loadWorkspaces);
    document.getElementById('audit-refresh-btn')?.addEventListener('click', loadAudit);
    document.getElementById('rj-refresh-btn')?.addEventListener('click', loadRefreshJobs);
    document.getElementById('rj-create-btn')?.addEventListener('click', async () => {
      const srcInput = document.getElementById('rj-source');
      const urlInput = document.getElementById('rj-url');
      const sourceId = srcInput?.value.trim() || '';
      const url = urlInput?.value.trim() || '';
      const intervalMs = document.getElementById('rj-interval')?.value || '5m';
      const incremental = Boolean(document.getElementById('rj-incremental')?.checked);
      if (!sourceId) { this.toast('Source ID or name is required.', 'error'); return; }
      if (!getSessionToken()) { this.toast('Sign in first to schedule a refresh job.', 'error'); return; }
      try {
        const res = await fetch('/api/refresh/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ sourceId, intervalMs, incremental, metadata: url ? { url } : {} })
        });
        const json = await res.json();
        if (!res.ok || !json.ok) { this.toast(json.error || 'Could not schedule refresh job.', 'error'); return; }
        this.toast('Refresh job scheduled.', 'success');
        loadRefreshJobs();
      } catch (e) {
        this.toast(`Schedule failed: ${e.message}`, 'error');
      }
    });
    document.getElementById('rj-list')?.addEventListener('click', async e => {
      const runBtn = e.target.closest('[data-rj-run]');
      if (!runBtn) return;
      const jobId = runBtn.dataset.rjRun;
      try {
        const res = await fetch(`/api/refresh/jobs/${encodeURIComponent(jobId)}/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({})
        });
        const json = await res.json();
        if (!res.ok || !json.ok) { this.toast(json.error || 'Run failed.', 'error'); return; }
        this.toast(`Refresh executed (${json.result?.count ?? 0} rows processed).`, 'success');
        loadRefreshJobs();
      } catch (err) {
        this.toast(`Run failed: ${err.message}`, 'error');
      }
    });
    document.getElementById('usage-refresh-btn')?.addEventListener('click', loadUsage);
    document.getElementById('sub-refresh-btn')?.addEventListener('click', loadSubscriptions);
    document.getElementById('sub-create-btn')?.addEventListener('click', async () => {
      const reportId = document.getElementById('sub-report-id')?.value.trim() || 'active_dashboard';
      const recipient = document.getElementById('sub-recipient')?.value.trim() || '';
      const channel = document.getElementById('sub-channel')?.value || 'email_digest';
      const cadence = document.getElementById('sub-cadence')?.value || 'daily';
      const webhookUrl = document.getElementById('sub-webhook-url')?.value.trim() || '';
      if (!getSessionToken()) { this.toast('Sign in first to create a subscription.', 'error'); return; }
      if (!recipient && channel === 'email_digest') { this.toast('Recipient email is required.', 'error'); return; }
      try {
        const res = await fetch('/api/subscriptions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ reportId, recipient: recipient || 'webhook', channel, cadence, webhookUrl })
        });
        const json = await res.json();
        if (!res.ok || !json.ok) { this.toast(json.error || 'Subscription failed.', 'error'); return; }
        this.toast('Subscription created.', 'success');
        loadSubscriptions();
      } catch (e) { this.toast(`Subscription error: ${e.message}`, 'error'); }
    });
    document.getElementById('sub-list')?.addEventListener('click', async e => {
      const dispBtn = e.target.closest('[data-sub-dispatch]');
      if (dispBtn) {
        const id = dispBtn.dataset.subDispatch;
        try {
          const res = await fetch(`/api/subscriptions/${encodeURIComponent(id)}/dispatch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders() },
            body: JSON.stringify({})
          });
          const json = await res.json();
          if (!res.ok || !json.ok) { this.toast(json.error || 'Dispatch failed.', 'error'); return; }
          this.toast('Snapshot dispatched!', 'success');
          loadSubscriptions();
        } catch (err) { this.toast(`Dispatch error: ${err.message}`, 'error'); }
        return;
      }
      const delBtn = e.target.closest('[data-sub-del]');
      if (delBtn) {
        const id = delBtn.dataset.subDel;
        try {
          const res = await fetch(`/api/subscriptions/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: authHeaders()
          });
          const json = await res.json();
          if (!res.ok || !json.ok) { this.toast(json.error || 'Delete failed.', 'error'); return; }
          this.toast('Subscription deleted.', 'info');
          loadSubscriptions();
        } catch (err) { this.toast(`Delete error: ${err.message}`, 'error'); }
      }
    });

    /* PLAT-5 Embed SDK host postMessage listener */
    window.addEventListener('message', (evt) => {
      if (evt.origin !== location.origin || !evt.data || typeof evt.data !== 'object') return;
      if (evt.data.type === 'DS_SET_THEME' && (evt.data.theme === 'dark' || evt.data.theme === 'light')) {
        this.state.theme = evt.data.theme;
        this._applyTheme();
      }
      if (evt.data.type === 'DS_SET_FILTERS' && Array.isArray(evt.data.filters)) {
        const page = this.getCurrentPage();
        if (page) {
          page.filters = evt.data.filters;
          this._renderPage();
        }
      }
    });

    document.getElementById('ws-list')?.addEventListener('click', async e => {
      const memberBtn = e.target.closest('[data-ws-member]');
      if (memberBtn) {
        const wsId = memberBtn.dataset.wsMember;
        const userId = (prompt('Member email or userId:') || '').trim();
        if (!userId) return;
        const role = (prompt('Role (viewer, editor, owner):', 'viewer') || 'viewer').trim();
        try {
          const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/members`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders() },
            body: JSON.stringify({ userId, email: userId.includes('@') ? userId : null, role })
          });
          const json = await res.json();
          if (!res.ok || !json.ok) { this.toast(json.error || 'Could not add member.', 'error'); return; }
          this.toast('Workspace member updated.', 'success');
          loadWorkspaces();
        } catch (err) {
          this.toast(`Error: ${err.message}`, 'error');
        }
        return;
      }
      const shareBtn = e.target.closest('[data-ws-share]');
      if (shareBtn) {
        const wsId = shareBtn.dataset.wsShare;
        try {
          const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/share`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders() },
            body: JSON.stringify({ role: 'viewer' })
          });
          const json = await res.json();
          if (!res.ok || !json.ok || !json.shareUrl) { this.toast(json.error || 'Could not generate share link.', 'error'); return; }
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(json.shareUrl);
            this.toast('Workspace share link copied to clipboard.', 'success');
          } else {
            prompt('Workspace share link:', json.shareUrl);
          }
        } catch (err) {
          this.toast(`Share failed: ${err.message}`, 'error');
        }
      }
    });


    /* Context menu */
    document.getElementById('ctx-bookmark')?.addEventListener('click', () => {
      if (this.selectedWidgetId) this.quickBookmarkWidget(this.selectedWidgetId);
      this.hideContextMenu();
    });
    document.getElementById('ctx-explain')?.addEventListener('click', () => {
      if (this.selectedWidgetId) {
        const insight = this.explainSelectedWidget(this.selectedWidgetId);
        if (insight) this.toast(insight, 'info');
      }
      this.hideContextMenu();
    });
    document.getElementById('ctx-export')?.addEventListener('click', () => {
      if (this.selectedWidgetId) this.exportWidgetData(this.selectedWidgetId);
      this.hideContextMenu();
    });
    document.getElementById('ctx-drillthrough')?.addEventListener('click', () => {
      const page = this.getCurrentPage();
      const widget = page?.widgets.find(w => w.id === this.selectedWidgetId);
      this.hideContextMenu();
      if (!widget) return;
      if (!widget.config?.drillThroughPageId) {
        this.openWidgetModal(widget.id);
        this.toast('Set a Drill-through Target Page in the widget editor first.', 'info');
        return;
      }
      this.openDrillThroughModal(widget.id);
    });
    document.getElementById('ctx-edit').addEventListener('click', () => { this.openWidgetModal(this.selectedWidgetId); this.hideContextMenu(); });
    document.getElementById('ctx-delete').addEventListener('click', () => { this.deleteWidget(this.selectedWidgetId); this.hideContextMenu(); });
    document.getElementById('ctx-duplicate').addEventListener('click', () => {
      const page = this.getCurrentPage();
      const orig = page?.widgets.find(w=>w.id===this.selectedWidgetId);
      if (orig) {
        const dup = JSON.parse(JSON.stringify(orig));
        dup.id = this._uid(); dup.title += ' (Copy)';
        const pos = CanvasManager.findNextSlot(page.widgets, dup.w, dup.h);
        dup.x = pos.x; dup.y = pos.y;
        page.widgets.push(dup);
        this.saveState(); this._renderPage();
        this.toast('Widget duplicated.','success');
      }
      this.hideContextMenu();
    });

    /* Undo / Redo (Ctrl+Z / Ctrl+Y) history stack (kept local to preserve App inventory) */
    const undoStack = [];
    const redoStack = [];
    const MAX_UNDO = 30;
    let isRestoringHistory = false;
    let lastSnapshot = JSON.stringify({ pages: this.state.pages, currentPageId: this.state.currentPageId });
    const updateUndoBtns = () => {
      const ub = document.getElementById('undo-btn');
      const rb = document.getElementById('redo-btn');
      if (ub) ub.disabled = undoStack.length === 0;
      if (rb) rb.disabled = redoStack.length === 0;
    };
    const origSaveState = this.saveState.bind(this);
    this.saveState = () => {
      if (!isRestoringHistory) {
        const nextSnap = JSON.stringify({ pages: this.state.pages, currentPageId: this.state.currentPageId });
        if (nextSnap !== lastSnapshot) {
          undoStack.push(lastSnapshot);
          if (undoStack.length > MAX_UNDO) undoStack.shift();
          redoStack.length = 0;
          lastSnapshot = nextSnap;
          updateUndoBtns();
        }
      }
      return origSaveState();
    };
    const applySnapshot = (snap) => {
      try {
        const parsed = JSON.parse(snap);
        isRestoringHistory = true;
        this.state.pages = parsed.pages;
        this.state.currentPageId = parsed.currentPageId;
        lastSnapshot = snap;
        origSaveState();
        this._renderTabs();
        this._renderFilters();
        this._renderPage();
        this._renderSidebar();
        updateUndoBtns();
      } finally {
        isRestoringHistory = false;
      }
    };
    const doUndo = () => {
      if (!undoStack.length) return;
      redoStack.push(lastSnapshot);
      applySnapshot(undoStack.pop());
      this.toast('Undid last change', 'info');
    };
    const doRedo = () => {
      if (!redoStack.length) return;
      undoStack.push(lastSnapshot);
      applySnapshot(redoStack.pop());
      this.toast('Redid change', 'info');
    };
    document.getElementById('undo-btn')?.addEventListener('click', doUndo);
    document.getElementById('redo-btn')?.addEventListener('click', doRedo);
    updateUndoBtns();

    document.addEventListener('click', () => this.hideContextMenu());
    document.addEventListener('keydown', e => {
      const inInput = Boolean(e.target.closest('input,select,textarea'));
      if (!inInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) doRedo(); else doUndo();
        return;
      }
      if (!inInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        doRedo();
        return;
      }
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-overlay.open').forEach(m=>this.closeModal(m.id));
        this.hideContextMenu();
      }
      if (e.key === 'Delete' && this.selectedWidgetId && !inInput) {
        this.deleteWidget(this.selectedWidgetId);
      }
    });

    /* Fields & Data Model section collapse/expand */
    const fieldsHeader = document.getElementById('fields-header');
    fieldsHeader?.addEventListener('click', () => fieldsHeader.classList.toggle('collapsed'));
    const modelHeader = document.getElementById('model-header');
    modelHeader?.addEventListener('click', () => modelHeader.classList.toggle('collapsed'));

    /* Visualizations panel */
    const runAutoDashboard = (sourceId = null, { onlyIfEmpty = false } = {}) => {
      const sid = sourceId || document.getElementById('viz-ds-select')?.value || this.state.activeSourceId;
      const src = sid ? DataManager.getSource(sid) : null;
      if (!src || !Array.isArray(src.data) || !src.data.length) {
        if (!onlyIfEmpty) this.toast('Load or select a data source first.', 'error');
        return;
      }
      const curPage = this.getCurrentPage();
      if (onlyIfEmpty && curPage && Array.isArray(curPage.widgets) && curPage.widgets.length > 0) {
        return;
      }
      const targetPage = (!onlyIfEmpty && curPage && Array.isArray(curPage.widgets) && curPage.widgets.length > 0)
        ? (() => {
            const np = this._addPage(false);
            np.name = `✨ ${src.name}`.slice(0, 28);
            return np;
          })()
        : (curPage || this._addPage(false));
      if (!Array.isArray(targetPage.widgets)) targetPage.widgets = [];
      const plan = InsightsEngine.buildAutoDashboard(sid);
      plan.widgets.forEach(w => {
        targetPage.widgets.push({
          id: this._uid(),
          type: w.type,
          title: w.title,
          x: w.x,
          y: w.y,
          w: w.w,
          h: w.h,
          ...(w.annotation ? { annotation: w.annotation } : {}),
          config: w.config
        });
      });
      this.state.activeSourceId = sid;
      this.saveState();
      this._renderTabs();
      this._renderPage();
      this._renderSidebar();
      Logger.action('Auto-dashboard generated', { sourceId: sid, widgets: plan.widgets.length });
      this.toast(`✨ Auto-analyzed "${src.name}" & generated ${plan.widgets.length} charts!`, 'success');
    };
    document.getElementById('auto-dashboard-btn')?.addEventListener('click', () => runAutoDashboard(null, { onlyIfEmpty: false }));
    document.getElementById('insights-auto-build-btn')?.addEventListener('click', () => {
      this.closeModal('insights-modal');
      runAutoDashboard(null, { onlyIfEmpty: false });
    });
    window.addEventListener('ds:auto-analyze-source', e => {
      const autoCheck = document.getElementById('auto-build-on-import');
      if (autoCheck && !autoCheck.checked) return;
      runAutoDashboard(e.detail?.sourceId || null, { onlyIfEmpty: true });
    });

    const vizDs = document.getElementById('viz-ds-select');
    vizDs?.addEventListener('change', () => {
      if (vizDs.value) this.state.activeSourceId = vizDs.value;
      this._refreshVizBodies();
    });
    const vizList = document.getElementById('viz-list');
    vizList?.addEventListener('click', e => {
      const addBtn = e.target.closest('[data-add-viz]');
      if (addBtn) {
        const dsId = document.getElementById('viz-ds-select')?.value;
        if (!dsId) { this.toast('Select a data source first.','error'); return; }
        this._addWidgetDirect(addBtn.dataset.addViz, dsId);
        return;
      }
      const head = e.target.closest('.viz-card-head');
      if (head) {
        const card = head.parentElement;
        card.classList.toggle('open');
        // Scroll the expanded card into view so all fields (incl. Aggregation) are reachable
        if (card.classList.contains('open')) {
          setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
        }
      }
    });
    // Re-render a card body when its X/Y field changes so the hint stays in sync
    vizList?.addEventListener('change', e => {
      const card = e.target.closest('.viz-card');
      if (!card) return;
      const ctId = card.dataset.viz;
      const ct   = CHART_TYPES.find(c=>c.id===ctId);
      const dsId = document.getElementById('viz-ds-select')?.value;
      const src  = DataManager.getSource(dsId);
      const body = document.getElementById(`viz-body-${ctId}`);
      if (ct && src && body) {
        const saved = this._collectConfig(ctId, dsId, src, 'vz', body);
        body.innerHTML = this._buildFieldInputs(ct, src, saved, 'vz');
      }
    });
  },

  /* ─────────────────────────────────────────────
     FILE UPLOAD
  ───────────────────────────────────────────── */

  /** Alias kept for existing call sites; _esc is the canonical escaper. */
  _escHtml(s) {
    return this._esc(s);
  },
};

Object.defineProperty(App, 'explainSelectedWidget', {
  value(widgetId, app = this, rowsOverride = null) {
    const ctx = app || this;
    const page = ctx.getCurrentPage
      ? ctx.getCurrentPage()
      : (ctx.state && Array.isArray(ctx.state.pages)
        ? ctx.state.pages.find(p => p.id === ctx.state.currentPageId)
        : null);

    const widget = page && Array.isArray(page.widgets)
      ? page.widgets.find(w => w.id === widgetId || w.id === (ctx.selectedWidgetId || widgetId))
      : null;

    if (!widget) return 'No widget is selected to explain.';

    const sourceId = widget.config?.dataSourceId || ctx.state?.activeSourceId || null;
    const source = (typeof DataManager !== 'undefined' && sourceId)
      ? DataManager.getSource(sourceId)
      : null;
    const rows = rowsOverride && Array.isArray(rowsOverride)
      ? rowsOverride
      : (source && Array.isArray(source.data) ? source.data : []);

    if (!rows.length) return 'This visual has no data to explain yet.';

    const insight = typeof ChartEngine !== 'undefined' && ChartEngine && typeof ChartEngine.explainVisual === 'function'
      ? ChartEngine.explainVisual(widget, rows)
      : 'This visual does not yet have an explanation model.';

    return insight;
  },
  writable: true,
  configurable: true,
  enumerable: false,
});

/* ── Boot ── */
document.addEventListener('DOMContentLoaded', async () => {
  // SEC-3: if a report lock exists, require passphrase before rendering (client-side obfuscation only)
  if (await SecretsVault.isLocked() && !sessionStorage.getItem('ds_session_unlocked')) {
    const p = prompt('This report is locked. Enter the passphrase to view:');
    const ok = p && await SecretsVault.unlockDashboard(p);
    if (!ok) {
      document.body.innerHTML = '<div style="display:flex;height:100vh;align-items:center;justify-content:center;font-family:Inter;color:#a0aec0">🔒 Report locked — incorrect passphrase.</div>';
      return;
    }
    sessionStorage.setItem('ds_session_unlocked', '1');
  }
  App.init();
});

if (typeof module !== 'undefined') module.exports = App;
