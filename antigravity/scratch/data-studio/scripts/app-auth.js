/* ==============================================
   DataStudio - App feature module: auth (app-auth.js)
   Split out of app.js; attaches its methods to the App object.
   Must be loaded after app.js (see index.html).
   ============================================== */
'use strict';

Object.assign(App, {
  async _getAiApiKey() {
    const settings = this.state && this.state.settings ? this.state.settings : {};
    const live = typeof this._activeAiApiKey === 'string' ? this._activeAiApiKey.trim() : '';
    if (live) return live;

    const current = typeof settings.aiApiKey === 'string' ? settings.aiApiKey.trim() : '';
    if (current) {
      this._activeAiApiKey = current;
      return current;
    }

    const vault = typeof SecretsVault !== 'undefined' ? SecretsVault : globalThis.SecretsVault;
    if (!vault || typeof vault.getSecret !== 'function') return '';

    try {
      const key = await vault.getSecret('data_studio_ai_key');
      if (key) {
        this._activeAiApiKey = String(key);
        settings.aiApiKey = '';
        return this._activeAiApiKey;
      }
    } catch (e) {
      console.warn('Could not read AI key from vault:', e);
    }

    this._activeAiApiKey = '';
    settings.aiApiKey = '';
    return '';
  },

  async _saveAiApiKey(value) {
    const settings = this.state && this.state.settings ? this.state.settings : {};
    const clean = value == null ? '' : String(value).trim();
    settings.aiApiKey = '';
    this._activeAiApiKey = '';

    const vault = typeof SecretsVault !== 'undefined' ? SecretsVault : globalThis.SecretsVault;
    if (!vault || typeof vault.setSecret !== 'function') return clean;

    try {
      if (clean && vault.isUnlocked && vault.isUnlocked()) {
        await vault.setSecret('data_studio_ai_key', clean);
        this._activeAiApiKey = clean;
      } else if (clean && vault.isUnlocked && !vault.isUnlocked()) {
        // Keep the key only in transient runtime memory while the lock is active.
        this._activeAiApiKey = clean;
      } else if (vault.removeSecret) {
        await vault.removeSecret('data_studio_ai_key').catch(() => {});
      }
    } catch (e) {
      console.warn('Could not persist AI key to vault:', e);
      this._activeAiApiKey = clean;
    }

    return clean;
  },

  async _openSettings() {
    document.getElementById('ai-provider-select').value = this.state.settings.aiProvider || 'heuristic';
    document.getElementById('ai-api-key-input').value   = await this._getAiApiKey();
    document.getElementById('default-widget-size').value = this.state.settings.defaultWidgetSize || 'medium';
    document.getElementById('ai-key-group').style.display = this.state.settings.aiProvider==='heuristic'?'none':'block';

    // Update Report Lock Status Button & Badge
    const lockBtn = document.getElementById('lock-report-btn');
    const lockBadge = document.getElementById('lock-status-badge');
    const isLocked = await SecretsVault.isLocked();
    if (lockBtn) {
      if (isLocked) {
        if (lockBadge) lockBadge.innerHTML = '🔒 Status: <span style="color:var(--danger)">Passphrase Lock Active</span>';
        lockBtn.textContent = '🔓 Remove / Clear Report Lock';
        lockBtn.className = 'btn-danger';
        lockBtn.style.marginTop = '8px';
      } else {
        if (lockBadge) lockBadge.innerHTML = '🔓 Status: <span style="color:var(--success)">Report is Public (No Lock)</span>';
        lockBtn.textContent = '🔒 Set Passphrase Lock';
        lockBtn.className = 'btn-secondary';
        lockBtn.style.marginTop = '8px';
      }
    }

    this.openModal('settings-modal');
  },

  /* SEC-3: client-side report lock (obfuscation, not real auth) */
  async _lockReport() {
    const isLocked = await SecretsVault.isLocked();
    if (isLocked) {
      if (confirm('Are you sure you want to REMOVE passphrase protection and make this report public?')) {
        SecretsVault.clearLock();
        sessionStorage.removeItem('ds_session_unlocked');
        localStorage.setItem('ds_lock_event', String(Date.now()));
        this.toast('Report lock permanently removed! Report is now public.', 'success');
        await this._openSettings();
      }
    } else {
      const p = prompt('Set a new report passphrase to lock:');
      if (!p || !p.trim()) return;
      await SecretsVault.lockDashboard(p.trim());
      sessionStorage.setItem('ds_session_unlocked', '1');
      localStorage.setItem('ds_lock_event', String(Date.now()));
      this.toast('Report locked! Viewers must enter this passphrase to open.', 'success');
      await this._openSettings();
    }
  },

  /* SEC-6: Secrets Vault */
  _openVault() {
    this.openModal('vault-modal');
    document.getElementById('vault-pass').value = '';
    document.getElementById('vault-panel').style.display = 'none';
    document.getElementById('vault-status').textContent = SecretsVault.isUnlocked() ? 'Vault already unlocked.' : '';
  },

  _bindVault() {
    const pass   = document.getElementById('vault-pass');
    const panel  = document.getElementById('vault-panel');
    const status = document.getElementById('vault-status');
    const list   = document.getElementById('vault-list');

    const renderList = async () => {
      const keys = await SecretsVault.listSecrets();
      list.innerHTML = keys.length
        ? keys.map(k=>`<div class="model-item"><span class="model-item-text">🔑 ${this._esc(k)}</span><button class="model-item-del" data-vk="${this._esc(k)}">✕</button></div>`).join('')
        : '<div class="sidebar-empty">No secrets stored</div>';
      list.querySelectorAll('[data-vk]').forEach(b=>b.addEventListener('click', async ()=>{
        await SecretsVault.removeSecret(b.dataset.vk);
        this.toast('Secret removed.','info'); renderList();
      }));
    };

    document.getElementById('vault-unlock-btn')?.addEventListener('click', async () => {
      const p = pass.value;
      if (!p) { status.textContent = 'Enter a passphrase.'; return; }
      try {
        const existing = localStorage.getItem('ds_vault');
        const ok = existing ? await SecretsVault.unlock(p) : await SecretsVault.init(p);
        if (!ok) { status.textContent = 'Wrong passphrase.'; return; }
        panel.style.display = 'block';
        status.textContent = 'Vault unlocked.';
        renderList();
      } catch (e) { status.textContent = 'Error: ' + e.message; }
    });

    document.getElementById('vault-set-btn')?.addEventListener('click', async () => {
      const k = document.getElementById('vault-key').value.trim();
      const v = document.getElementById('vault-value').value;
      if (!k) { this.toast('Name required.','error'); return; }
      try {
        await SecretsVault.setSecret(k, v);
        document.getElementById('vault-key').value='';
        document.getElementById('vault-value').value='';
        this.toast('Secret saved (encrypted).','success');
        renderList();
      } catch (e) { this.toast('Error: ' + e.message,'error'); }
    });
  },

  /* SEC-3: (duplicate removed — canonical _lockReport is above) */

  /* ─────────────────────────────────────────────
     BOOKMARKS & PRESENTATION MODE (VIZ-6)
  ───────────────────────────────────────────── */

  /* ── Connections Modal Logic ── */
  async _openConnectionsModal() {
    this.openModal('connections-modal');
    this._renderConnections();
  },

  async _renderConnections() {
    const list = document.getElementById('conn-list');
    if (!list) return;
    
    // In our design, connections can be stored under a key in the secrets vault
    if (!SecretsVault.isUnlocked()) {
      list.innerHTML = `<div class="sidebar-empty">Vault locked. <button class="btn-secondary btn-sm" onclick="App._openVault()">Unlock Secrets Vault</button> to view/manage connections.</div>`;
      return;
    }

    try {
      const stored = await SecretsVault.getSecret('saved_connections');
      const conns = stored ? JSON.parse(stored) : [];
      if (!conns.length) {
        list.innerHTML = `<div class="sidebar-empty">No saved connections yet.</div>`;
        return;
      }
      list.innerHTML = conns.map((c, i) => `
        <div class="model-item">
          <span class="model-item-text">
            <strong>${this._escHtml(c.name)}</strong> 
            <span class="model-expr" style="font-size:0.75rem">${this._escHtml(c.endpoint)}</span>
          </span>
          <button class="model-item-del" data-rm-conn="${i}">✕</button>
        </div>
      `).join('');

      // Add delete listeners
      list.querySelectorAll('[data-rm-conn]').forEach(b => {
        b.addEventListener('click', async () => {
          const idx = Number(b.dataset.rmConn);
          conns.splice(idx, 1);
          await SecretsVault.setSecret('saved_connections', JSON.stringify(conns));
          this.toast('Connection removed.', 'info');
          this._renderConnections();
        });
      });
    } catch(e) {
      list.innerHTML = `<div class="sidebar-empty text-danger">Error loading connections: ${this._esc(e.message)}</div>`;
    }
  },
});
