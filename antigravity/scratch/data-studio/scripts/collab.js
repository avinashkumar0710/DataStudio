/* ==============================================
   DataStudio — Real-Time Multi-User Collaboration (collab.js)
   ============================================== */
'use strict';

const CollabManager = {
  roomId: null,
  channel: null,
  ws: null,
  activeUsers: {},

  /**
   * Per-tab client identity. Never rely on the user id alone: two anonymous
   * tabs would otherwise collide on 'anonymous' and silently drop each other's
   * messages, and a signed-in user's own messages could not be distinguished
   * from another peer signed in with the same account.
   */
  _clientId: 'client_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9),
  _clock: 0,

  nextRev() {
    this._clock += 1;
    return { clock: this._clock, ts: Date.now(), senderId: this._clientId };
  },

  compareRev(a, b) {
    if (!a && !b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    const ac = Number(a.clock || 0), bc = Number(b.clock || 0);
    if (ac !== bc) return ac > bc ? 1 : -1;
    const at = Number(a.ts || 0), bt = Number(b.ts || 0);
    if (at !== bt) return at > bt ? 1 : -1;
    const as = String(a.senderId || ''), bs = String(b.senderId || '');
    if (as !== bs) return as > bs ? 1 : -1;
    return 0;
  },

  mergeState(localState = {}, incomingState = {}) {
    if (!incomingState || typeof incomingState !== 'object') return localState;
    if (!Array.isArray(localState.pages)) return { ...localState, ...incomingState };
    if (!Array.isArray(incomingState.pages)) return { ...localState, ...incomingState };

    const mergedPages = new Map();
    localState.pages.forEach(p => {
      if (p && p.id) mergedPages.set(p.id, { ...p, widgets: Array.isArray(p.widgets) ? p.widgets.map(w => ({ ...w })) : [] });
    });

    incomingState.pages.forEach(inPage => {
      if (!inPage || !inPage.id) return;
      const curPage = mergedPages.get(inPage.id);
      if (!curPage) {
        mergedPages.set(inPage.id, { ...inPage, widgets: Array.isArray(inPage.widgets) ? inPage.widgets.map(w => ({ ...w })) : [] });
        return;
      }
      const wMap = new Map();
      (curPage.widgets || []).forEach(w => { if (w && w.id) wMap.set(w.id, w); });
      (inPage.widgets || []).forEach(inW => {
        if (!inW || !inW.id) return;
        const curW = wMap.get(inW.id);
        if (!curW) {
          wMap.set(inW.id, { ...inW });
        } else if (this.compareRev(inW._rev, curW._rev) >= 0) {
          wMap.set(inW.id, { ...curW, ...inW });
        }
        if (inW._rev && Number(inW._rev.clock || 0) > this._clock) {
          this._clock = Number(inW._rev.clock);
        }
      });
      mergedPages.set(inPage.id, { ...curPage, ...inPage, widgets: Array.from(wMap.values()) });
    });

    const pages = Array.from(mergedPages.values());
    const currentPageId = pages.some(p => p.id === localState.currentPageId)
      ? localState.currentPageId
      : (incomingState.currentPageId || pages[0]?.id || null);
    return { ...localState, ...incomingState, pages, currentPageId };
  },

  init() {
    // 1. Initialize local BroadcastChannel for multi-tab collaboration
    try {
      this.channel = new BroadcastChannel('datastudio_collab');
      this.channel.onmessage = (e) => this.handleMessage(e.data);
    } catch(e) {}

    // 2. Initialize WebSocket collaboration if online
    this._connectWS();
  },

  _connectWS(onOpenMsg = null) {
    try {
      if (this.ws) { try { this.ws.close(); } catch (e) {} }
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const room = encodeURIComponent(this.roomId || 'default_workspace');
      const wsUrl = `${protocol}//${location.host}/ws/collab?room=${room}`;
      this.ws = new WebSocket(wsUrl);
      this.ws.onopen = () => {
        if (onOpenMsg && this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify(onOpenMsg));
        }
      };
      this.ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          this.handleMessage(msg);
        } catch(err) {}
      };
    } catch(e) {}
  },

  joinRoom(roomId) {
    this.roomId = roomId || 'default_workspace';
    const joinPayload = {
      type: 'USER_JOINED',
      user: typeof AuthManager !== 'undefined' ? AuthManager.getUser() : null,
      roomId: this.roomId,
      senderId: this._clientId
    };
    this._connectWS(joinPayload);
    if (this.channel) this.channel.postMessage(joinPayload);
    if (typeof App !== 'undefined') App.toast(`Joined Collaboration Room: ${this.roomId} 👥`, 'success');
  },

  broadcast(msg) {
    msg.roomId = this.roomId || 'default_workspace';
    msg.senderId = this._clientId;

    // Broadcast across browser tabs
    if (this.channel) this.channel.postMessage(msg);

    // Broadcast across WebSocket server
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  },

  /**
   * Structural validation for inbound collaboration messages.
   * Messages can arrive from other tabs or a (future) WebSocket relay, so
   * treat them as untrusted: check shape, types and room before acting.
   */
  _isValidMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return false;
    if (typeof msg.type !== 'string') return false;
    if (typeof msg.senderId !== 'string' || !msg.senderId) return false;
    if (typeof msg.roomId !== 'string' || !msg.roomId) return false;
    if (msg.roomId !== (this.roomId || 'default_workspace')) return false;
    return true;
  },

  /**
   * Validate a widget position payload. Coerce to finite numbers within sane
   * bounds so a malformed/oversized value cannot corrupt the canvas layout.
   */
  _sanitizeGeometry(w, msg) {
    const MAX = 50;
    const num = (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(0, Math.min(MAX, n)) : null;
    };
    const x = num(msg.x), y = num(msg.y), nw = num(msg.w), nh = num(msg.h);
    if (x === null || y === null || nw === null || nh === null) return false;
    w.x = x; w.y = y; w.w = nw; w.h = nh;
    return true;
  },

  handleMessage(msg) {
    if (!this._isValidMessage(msg)) return;
    if (msg.senderId === this._clientId) return; // own echo (BroadcastChannel)

    switch (msg.type) {
      case 'WIDGET_MOVE':
        if (typeof App !== 'undefined' && App.state) {
          const page = App.getCurrentPage();
          const w = page?.widgets?.find(x => x.id === msg.widgetId);
          if (w && typeof msg.widgetId === 'string' && this._sanitizeGeometry(w, msg)) {
            App._renderPage();
          }
        }
        break;

      case 'USER_JOINED':
        if (msg.user && typeof msg.user.name === 'string' && msg.user.name && typeof App !== 'undefined') {
          App.toast(`${msg.user.name} joined the room 👥`, 'info');
        }
        break;

      case 'STATE_SYNC':
        if (this._isValidState(msg.state) && typeof App !== 'undefined') {
          if (msg.state._sources && typeof DataManager !== 'undefined') DataManager.restore(msg.state._sources);
          if (msg.state._model && typeof ModelManager !== 'undefined') ModelManager.restore(msg.state._model);
          App.state = this.mergeState(App.state || {}, msg.state);
          App._renderPage();
          App._renderTabs();
          App._renderSidebar();
        }
        break;

      case 'WIDGET_PATCH':
        if (typeof App !== 'undefined' && App.state && msg.widget && typeof msg.widget.id === 'string') {
          const page = App.getCurrentPage();
          if (page && Array.isArray(page.widgets)) {
            const idx = page.widgets.findIndex(w => w.id === msg.widget.id);
            if (idx === -1) {
              page.widgets.push(msg.widget);
              App._renderPage();
            } else if (this.compareRev(msg.widget._rev, page.widgets[idx]._rev) >= 0) {
              page.widgets[idx] = { ...page.widgets[idx], ...msg.widget };
              App._renderPage();
            }
          }
        }
        break;
    }
  },

  /**
   * Validate a STATE_SYNC payload before it replaces local app state.
   * Requires the structural minimum of a persisted dashboard: a non-empty
   * pages array of plain objects with string ids, and a string currentPageId
   * that actually exists in it.
   */
  _isValidState(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
    const pages = state.pages;
    if (!Array.isArray(pages) || pages.length === 0) return false;
    if (!pages.every(p => p && typeof p === 'object' && !Array.isArray(p) && typeof p.id === 'string')) return false;
    if (typeof state.currentPageId !== 'string' || !pages.some(p => p.id === state.currentPageId)) return false;
    return true;
  },

  syncWidgetMove(widgetId, x, y, w, h) {
    this.broadcast({ type: 'WIDGET_MOVE', widgetId, x, y, w, h });
  },

  syncWidgetPatch(widget) {
    if (!widget || !widget.id) return;
    widget._rev = this.nextRev();
    this.broadcast({ type: 'WIDGET_PATCH', widget });
  },

  syncDashboardState(state) {
    if (state && Array.isArray(state.pages)) {
      const rev = this.nextRev();
      state.pages.forEach(p => {
        if (Array.isArray(p?.widgets)) {
          p.widgets.forEach(w => { if (w && !w._rev) w._rev = rev; });
        }
      });
    }
    this.broadcast({ type: 'STATE_SYNC', state });
  }
};

if (typeof module !== 'undefined') module.exports = CollabManager;
