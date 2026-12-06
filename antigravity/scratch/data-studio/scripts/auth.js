/* ==============================================
   DataStudio — Google Authentication & Session Manager (auth.js)
   ============================================== */
'use strict';

const AuthManager = {
  USER_KEY: 'ds_user_session',
  SESSION_TOKEN_KEY: 'ds_session_token',
  _currentUser: null,

  /**
   * Helper to decode a JWT token (e.g. Google ID Token) without external libraries
   */
  _parseJwt(token) {
    if (typeof token !== 'string') return null;
    const segments = token.split('.');
    if (segments.length !== 3 || !segments[1]) return null;
    try {
      const base64Url = segments[1];
      const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
      const jsonPayload = decodeURIComponent(
        atob(base64)
          .split('')
          .map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
          .join('')
      );
      return JSON.parse(jsonPayload);
    } catch (e) {
      console.warn('Failed to parse JWT token:', e);
      return null;
    }
  },

  /**
   * Initialize session state from storage
   */
  async init() {
    try {
      const raw = localStorage.getItem(this.USER_KEY);
      if (raw) {
        this._currentUser = JSON.parse(raw);
      }
    } catch (e) {
      this._currentUser = null;
    }
    const token = localStorage.getItem(this.SESSION_TOKEN_KEY);
    if (token) {
      try {
        const res = await fetch('/api/auth/session', {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const json = await res.json();
          if (json && json.user) {
            this._currentUser = json.user;
            localStorage.setItem(this.USER_KEY, JSON.stringify(json.user));
          }
        } else {
          localStorage.removeItem(this.SESSION_TOKEN_KEY);
        }
      } catch (e) {
        localStorage.removeItem(this.SESSION_TOKEN_KEY);
      }
    }
    this._updateUI();
    this.initGoogleSDK();
  },

  /**
   * Get current logged in user or null
   */
  getUser() {
    return this._currentUser;
  },

  /**
   * Check if user is logged in
   */
  isLoggedIn() {
    return !!this._currentUser;
  },

  /**
   * Escape a string for safe interpolation into HTML (attribute or text context).
   * User-controlled fields (name, email, picture) must never be interpolated raw.
   */
  _escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  },

  /**
   * Handle Google Credential Callback
   */
  async _loginToServer(user) {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user })
      });
      const json = await res.json();
      if (res.ok && json && json.token) {
        localStorage.setItem(this.SESSION_TOKEN_KEY, json.token);
        if (json.user && typeof json.user === 'object') {
          this._currentUser = { ...(this._currentUser || {}), ...json.user };
          localStorage.setItem(this.USER_KEY, JSON.stringify(this._currentUser));
        }
        return json.token;
      }
    } catch (e) {
      console.warn('Server auth login failed:', e);
    }
    return null;
  },

  async handleGoogleCredential(credential) {
    const payload = this._parseJwt(credential);
    if (!payload || !payload.email) {
      if (typeof App !== 'undefined') App.toast('Invalid Google credentials.', 'error');
      return false;
    }

    const user = {
      id: payload.sub,
      name: payload.name || payload.email.split('@')[0],
      email: payload.email,
      picture: payload.picture || '',
      authProvider: 'google',
      loggedInAt: Date.now(),
      role: 'owner'
    };

    this._currentUser = user;
    localStorage.setItem(this.USER_KEY, JSON.stringify(user));

    try {
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: credential, user })
      });
      const json = await res.json();
      if (json && json.token) {
        localStorage.setItem(this.SESSION_TOKEN_KEY, json.token);
      }
    } catch(e){}

    this._updateUI();
    if (typeof App !== 'undefined') {
      App.toast(`Welcome back, ${user.name}! 👋`, 'success');
      App.closeModal('auth-modal');
    }
    return true;
  },

  _getConfiguredGoogleClientId() {
    const raw = (localStorage.getItem('ds_google_client_id') || '').trim();
    if (!raw || raw.startsWith('YOUR_GOOGLE_CLIENT_ID') || raw.includes('-sample.apps.googleusercontent.com')) {
      return '';
    }
    return raw;
  },

  /**
   * Genuine Google OAuth 2.0 Token Client Popup Sign-In
   */
  loginWithGooglePopup() {
    const clientId = this._getConfiguredGoogleClientId();
    if (!clientId) {
      if (typeof App !== 'undefined') App.toast('Configure your Google OAuth Client ID below, or use Demo Sign-In.', 'info');
      return;
    }
    if (typeof google === 'undefined' || !google.accounts || !google.accounts.oauth2) {
      if (typeof App !== 'undefined') App.toast('Google OAuth library loading... Please try again.', 'warning');
      return;
    }
    try {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: 'https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/userinfo.email',
        callback: async (tokenResponse) => {
          if (tokenResponse && tokenResponse.access_token) {
            try {
              const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                headers: { Authorization: `Bearer ${tokenResponse.access_token}` }
              });
              const profile = await res.json();
              if (profile && profile.email) {
                const user = {
                  id: profile.sub,
                  name: profile.name || profile.given_name || profile.email.split('@')[0],
                  email: profile.email,
                  picture: profile.picture || '',
                  authProvider: 'google',
                  loggedInAt: Date.now()
                };
                this._currentUser = user;
                localStorage.setItem(this.USER_KEY, JSON.stringify(user));
                await this._loginToServer({ ...user, role: 'owner' });
                this._updateUI();
                if (typeof App !== 'undefined') {
                  App.toast(`Signed in with Google as ${user.name}! ✅`, 'success');
                  App.closeModal('auth-modal');
                }
              }
            } catch(e) {
              if (typeof App !== 'undefined') App.toast('Failed to fetch Google profile.', 'error');
            }
          }
        }
      });
      client.requestAccessToken();
    } catch(e) {
      console.warn('Google Popup OAuth error:', e);
      if (typeof App !== 'undefined') App.toast('Google Sign In error: ' + e.message, 'error');
    }
  },

  /**
   * Simulated / Demo Sign In (fallback when testing without live Google Client ID)
   */
  async loginDemo(name, email) {
    const user = {
      id: 'demo_' + Date.now(),
      name: name || 'Demo User',
      email: email || 'user@example.com',
      picture: 'https://lh3.googleusercontent.com/a/default-user',
      authProvider: 'demo',
      loggedInAt: Date.now()
    };
    this._currentUser = user;
    localStorage.setItem(this.USER_KEY, JSON.stringify(user));
    await this._loginToServer({ ...user, role: 'owner' });
    this._updateUI();
    if (typeof App !== 'undefined') {
      App.toast(`Signed in as ${user.name} ✅`, 'success');
      App.closeModal('auth-modal');
    }
  },

  /**
   * Log out current user
   */
  logout() {
    this._currentUser = null;
    localStorage.removeItem(this.USER_KEY);
    localStorage.removeItem(this.SESSION_TOKEN_KEY);
    this._updateUI();
    if (typeof App !== 'undefined') {
      App.toast('Logged out successfully.', 'info');
      App.closeModal('auth-modal');
    }
  },

  /**
   * Render or update user profile avatar / login button in header
   */
  _updateUI() {
    const btn = document.getElementById('auth-btn');
    const profileWrap = document.getElementById('user-profile-wrap');
    if (!btn || !profileWrap) return;

    if (this.isLoggedIn()) {
      const u = this._currentUser;
      // Escape all user-controlled fields before HTML interpolation (XSS defense)
      const name = this._escapeHtml(u.name);
      const email = this._escapeHtml(u.email);
      const picture = this._escapeHtml(u.picture);
      btn.style.display = 'none';
      profileWrap.style.display = 'flex';
      profileWrap.style.position = 'relative';
      profileWrap.innerHTML = `
        <div class="user-avatar-badge" id="user-badge-toggle" title="Click to view account / Sign Out">
          ${picture ? `<img src="${picture}" alt="${name}" class="user-avatar-img">` : `<div class="user-avatar-initials">${name ? name[0].toUpperCase() : 'U'}</div>`}
          <span class="user-name-text">${name}</span>
          <span class="caret">▾</span>
        </div>
        <div class="user-dropdown-menu" id="user-dropdown-menu" style="display:none; position:absolute; right:0; top:calc(100% + 6px); min-width:210px; z-index:10000; background:var(--bg-card); border:1px solid var(--border); border-radius:var(--radius-md); box-shadow:var(--shadow-md);">
          <div class="user-dropdown-header" style="padding:10px; border-bottom:1px solid var(--border);">
            <strong style="display:block; font-size:0.85rem; color:var(--text-1);">${name}</strong>
            <small style="font-size:0.75rem; color:var(--text-3); word-break:break-all;">${email}</small>
          </div>
          <div style="padding:6px;">
            <button class="ctx-btn ctx-danger" id="logout-btn" style="width:100%; display:flex; align-items:center; gap:8px; padding:8px 10px; color:var(--danger); font-weight:600; cursor:pointer; background:transparent; border:none; text-align:left;">
              🚪 Sign Out
            </button>
          </div>
        </div>
      `;

      // Wire toggle menu & logout
      const badge = profileWrap.querySelector('#user-badge-toggle');
      const menu = profileWrap.querySelector('#user-dropdown-menu');
      badge?.addEventListener('click', (e) => {
        e.stopPropagation();
        const isHidden = menu.style.display === 'none' || !menu.style.display;
        menu.style.display = isHidden ? 'block' : 'none';
      });
      menu?.addEventListener('click', (e) => e.stopPropagation());
      if (!this._docClickBound) {
        this._docClickBound = true;
        document.addEventListener('click', () => {
          const m = document.getElementById('user-dropdown-menu');
          if (m) m.style.display = 'none';
        });
      }
      profileWrap.querySelector('#logout-btn')?.addEventListener('click', () => this.logout());

    } else {
      btn.style.display = 'inline-flex';
      profileWrap.style.display = 'none';
      profileWrap.innerHTML = '';
    }

    // Sync settings modal controls if present
    const sStatus = document.getElementById('settings-auth-status');
    const sSignOut = document.getElementById('settings-signout-btn');
    if (sStatus) {
      if (this.isLoggedIn()) {
        sStatus.textContent = `Signed in as ${this._currentUser.name} (${this._currentUser.email})`;
        if (sSignOut) sSignOut.style.display = 'block';
      } else {
        sStatus.textContent = 'Not signed in';
        if (sSignOut) sSignOut.style.display = 'none';
      }
    }
  },

  /**
   * Initialize Google Identity Services (GIS) library
   */
  initGoogleSDK() {
    const clientId = this._getConfiguredGoogleClientId();
    const container = document.getElementById('g_id_onload_container');
    if (!clientId) {
      if (container) {
        container.textContent = 'Set a custom Google OAuth Client ID below to enable One-Tap Sign-In.';
        container.style.fontSize = '0.78rem';
        container.style.color = 'var(--text-3)';
        container.style.alignItems = 'center';
      }
      return;
    }
    if (typeof google === 'undefined' || !google.accounts || !google.accounts.id) {
      return;
    }
    try {
      google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => this.handleGoogleCredential(response.credential),
        auto_select: false
      });

      if (container) {
        container.innerHTML = '';
        google.accounts.id.renderButton(container, {
          theme: 'outline',
          size: 'large',
          type: 'standard',
          shape: 'rectangular',
          text: 'signin_with',
          logo_alignment: 'left'
        });
      }
    } catch(e) {
      console.warn('Google SDK init error:', e);
    }
  }
};

if (typeof module !== 'undefined') module.exports = AuthManager;
