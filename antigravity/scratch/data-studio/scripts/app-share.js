/* ==============================================
   DataStudio - App feature module: share (app-share.js)
   Split out of app.js; attaches its methods to the App object.
   Must be loaded after app.js (see index.html).
   ============================================== */
'use strict';

Object.assign(App, {
  /* ── SHARE-6: threaded comments on widgets ──
     Each widget holds `comments[]`: {id, author, text, ts, resolved}.
     Legacy `annotation` string is preserved and shown as the first entry. */
  _commentAuthor() {
    try {
      const raw = localStorage.getItem('ds_user_session');
      const u = raw ? JSON.parse(raw) : null;
      if (u && (u.name || u.email)) return String(u.name || u.email);
    } catch (e) {}
    return 'Analyst';
  },

  openCommentsModal(widgetId) {
    const page = this.getCurrentPage();
    const widget = page?.widgets?.find(w => w.id === widgetId);
    if (!widget) return;
    if (!Array.isArray(widget.comments)) widget.comments = [];
    let modal = document.getElementById('comments-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal-overlay';
      modal.id = 'comments-modal';
      modal.innerHTML = `
        <div class="modal">
          <div class="modal-header"><h2 id="comments-title">Comments</h2><button class="modal-close" data-close="comments-modal">✕</button></div>
          <div class="modal-body">
            <div id="comments-list" class="model-items" style="max-height:300px;overflow:auto;"></div>
            <div class="model-form-row" style="margin-top:10px;">
              <input class="form-input" id="comments-input" placeholder="Add a comment…" style="flex:2">
              <button class="btn-primary" id="comments-add">Comment</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(modal);
      modal.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => this.closeModal('comments-modal')));
    }
    modal.dataset.widgetId = widgetId;
    this._renderComments(widgetId);
    const input = modal.querySelector('#comments-input');
    const add = modal.querySelector('#comments-add');
    const fresh = add.cloneNode(true);
    add.parentNode.replaceChild(fresh, add);
    const submit = () => {
      const text = input.value.trim();
      if (!text) return;
      this.addComment(widgetId, text);
      input.value = '';
    };
    fresh.addEventListener('click', submit);
    input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
    this.openModal('comments-modal');
    setTimeout(() => input.focus(), 100);
  },

  _renderComments(widgetId) {
    const page = this.getCurrentPage();
    const widget = page?.widgets?.find(w => w.id === widgetId);
    const list = document.getElementById('comments-list');
    if (!widget || !list) return;
    document.getElementById('comments-title').textContent = `Comments — ${widget.title || 'Widget'}`;
    const items = [];
    if (widget.annotation) {
      items.push(`<div class="model-item"><span class="model-item-text">📌 <em>Note:</em> ${this._esc(widget.annotation)}</span><button class="model-item-del" data-cmt-migrate title="Convert to thread">→</button></div>`);
    }
    const threads = Array.isArray(widget.comments) ? widget.comments : [];
    if (!threads.length && !widget.annotation) {
      list.innerHTML = '<div class="sidebar-empty">No comments yet — start the discussion.</div>';
    } else {
      list.innerHTML = items.join('') + threads.map(c => `
        <div class="model-item${c.resolved ? ' resolved' : ''}">
          <span class="model-item-text">${c.resolved ? '✅ ' : ''}<strong>${this._esc(c.author || 'Analyst')}</strong>
          <small style="opacity:0.6">${c.ts ? new Date(c.ts).toLocaleString() : ''}</small><br>${this._esc(c.text || '')}</span>
          <button class="model-item-btn" data-cmt-resolve="${this._esc(c.id)}" title="${c.resolved ? 'Reopen' : 'Resolve'}">${c.resolved ? '↩' : '✓'}</button>
          <button class="model-item-del" data-cmt-del="${this._esc(c.id)}" title="Delete">✕</button>
        </div>`).join('');
    }
    list.querySelector('[data-cmt-migrate]')?.addEventListener('click', () => {
      this.addComment(widgetId, widget.annotation, { silent: true });
      delete widget.annotation;
      this.saveState(); this._renderComments(widgetId); this._renderPage();
    });
    list.querySelectorAll('[data-cmt-resolve]').forEach(b => b.addEventListener('click', () => {
      this.resolveComment(widgetId, b.dataset.cmtResolve);
    }));
    list.querySelectorAll('[data-cmt-del]').forEach(b => b.addEventListener('click', () => {
      this.deleteComment(widgetId, b.dataset.cmtDel);
    }));
  },

  addComment(widgetId, text, opts = {}) {
    const page = this.getCurrentPage();
    const widget = page?.widgets?.find(w => w.id === widgetId);
    if (!widget || !String(text || '').trim()) return null;
    if (!Array.isArray(widget.comments)) widget.comments = [];
    const c = {
      id: (this._uid ? this._uid() : `cmt_${Date.now()}`),
      author: this._commentAuthor(),
      text: String(text).trim().slice(0, 2000),
      ts: new Date().toISOString(),
      resolved: false,
    };
    widget.comments.push(c);
    Logger.action('Comment added', { widget: widgetId, author: c.author });
    this.saveState();
    this._renderComments(widgetId);
    this._renderPage();
    if (!opts.silent) this.toast('Comment added.', 'success');
    return c;
  },

  resolveComment(widgetId, commentId) {
    const widget = this.getCurrentPage()?.widgets?.find(w => w.id === widgetId);
    const c = widget?.comments?.find(x => x.id === commentId);
    if (!c) return;
    c.resolved = !c.resolved;
    this.saveState(); this._renderComments(widgetId); this._renderPage();
    this.toast(c.resolved ? 'Comment resolved.' : 'Comment reopened.', 'info');
  },

  deleteComment(widgetId, commentId) {
    const widget = this.getCurrentPage()?.widgets?.find(w => w.id === widgetId);
    if (!widget) return;
    widget.comments = (widget.comments || []).filter(x => x.id !== commentId);
    this.saveState(); this._renderComments(widgetId); this._renderPage();
    this.toast('Comment deleted.', 'info');
  },

  openShareModal() {
    const input = document.getElementById('share-link-input');
    const status = document.getElementById('share-status');
    if (input) input.value = '';
    if (status) status.innerHTML = '';
    this.openModal('share-modal');
  },

  async generateShareLink() {
    const input  = document.getElementById('share-link-input');
    const status = document.getElementById('share-status');
    const compress = document.getElementById('share-compress')?.checked !== false;
    if (!input) return;

    try {
      if (status) status.innerHTML = '⏳ Generating link…';
      const { data } = await PersistenceManager.encodeShare(this.state, DataManager, compress);
      const url = `${location.origin}${location.pathname}#dash=${data}`;
      input.value = url;
      input.select();
      Logger.action('Share link generated', { compressed: compress, bytes: data.length });
      if (status) {
        const kb = Math.round((data.length * 3 / 4) / 1024);
        status.innerHTML = `✅ Link ready (${(compress ? 'compressed' : 'raw')}, ~${kb} KB). Anyone with this link can view your dashboard.`;
      }
      this.toast('Share link generated.','success');
    } catch(e) {
      console.error('Share failed:', e);
      if (status) status.innerHTML = `❌ ${this._esc(e.message)}`;
      this.toast('Failed to generate link.','error');
    }
  },

  async openPublishModal() {
    const input = document.getElementById('publish-link-input');
    const status = document.getElementById('publish-status');
    const banner = document.getElementById('publish-lock-banner');
    const snippetEl = document.getElementById('publish-embed-snippet');
    if (input) input.value = '';
    if (status) status.innerHTML = '';
    if (snippetEl) snippetEl.value = '';
    const copySnippetBtn = document.getElementById('copy-embed-snippet-btn');
    if (copySnippetBtn && !copySnippetBtn.dataset.bound) {
      copySnippetBtn.dataset.bound = '1';
      copySnippetBtn.addEventListener('click', async () => {
        if (!snippetEl || !snippetEl.value) { this.toast('Publish first to generate snippet.', 'info'); return; }
        try { await navigator.clipboard.writeText(snippetEl.value); } catch (e) {}
        this.toast('Embed SDK snippet copied!', 'success');
      });
    }

    const isLocked = await SecretsVault.isLocked();
    if (banner) {
      if (isLocked) {
        banner.innerHTML = `🔒 <strong>Report Lock Active:</strong> Security passphrase is active. Viewers opening the published link will be required to enter the passphrase to view the interactive report.`;
        banner.style.background = 'var(--accent-muted)';
        banner.style.color = 'var(--accent)';
      } else {
        banner.innerHTML = `💡 <strong>Public Interactive Dashboard:</strong> Anyone with the published URL can view and cross-filter interactive charts. (Optional: Lock with a passphrase in Settings).`;
        banner.style.background = 'var(--bg-base)';
        banner.style.color = 'var(--text-2)';
      }
    }
    this.openModal('publish-modal');
  },

  async publishDashboard() {
    const input = document.getElementById('publish-link-input');
    const status = document.getElementById('publish-status');
    if (!input) return;

    try {
      if (status) status.innerHTML = '⏳ Packaging dashboard pages, visual layouts & datasets...';

      const { data } = await PersistenceManager.encodeShare(this.state, DataManager, true);
      const localUrl = `${location.origin}${location.pathname}#dash=${data}`;
      let publishUrl = localUrl;

      try {
        const token = localStorage.getItem('ds_session_token');
        const sensitivity = document.getElementById('publish-sensitivity')?.value || 'internal';
        const password = document.getElementById('publish-password')?.value.trim() || '';
        const res = await fetch('/api/publish', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify({
            title: 'dashboard',
            roomId: (typeof CollabManager !== 'undefined' && CollabManager.roomId) ? CollabManager.roomId : 'default_workspace',
            sensitivity,
            ...(password ? { password } : {}),
            payload: data
          })
        });

        if (res.ok) {
          const json = await res.json();
          if (json && (json.url || json.embedUrl)) publishUrl = json.url || json.embedUrl;
          const snippetEl = document.getElementById('publish-embed-snippet');
          if (snippetEl && json && (json.embedUrl || json.url)) {
            const targetUrl = json.embedUrl || json.url;
            snippetEl.value = `<div id="ds-embed"></div>\n<script src="${location.origin}/scripts/embed-sdk.js"></script>\n<script>DataStudioEmbed.mount('#ds-embed', { url: ${JSON.stringify(targetUrl)}, height: '600px' });</script>`;
          }
        } else if (res.status === 401) {
          console.warn('Server publish requires login; staying with local share payload fallback.');
        }
      } catch (e) {
        console.warn('Server publish unavailable, using local share payload fallback:', e);
      }

      input.value = publishUrl;
      input.select();

      try {
        await navigator.clipboard.writeText(publishUrl);
      } catch(e) {
        document.execCommand('copy');
      }

      const isLocked = await SecretsVault.isLocked();
      const kb = Math.round((data.length * 3 / 4) / 1024);

      if (status) {
        const isServerBacked = publishUrl.includes('/publish/');
        const urlLabel = isServerBacked ? 'server-backed publish URL' : 'share URL';
        status.innerHTML = `✅ <strong>Dashboard Published Successfully!</strong> (~${kb} KB payload).<br>${urlLabel} copied to clipboard. Viewers can interact & cross-filter with zero setup${isLocked ? ' (Passphrase protected)' : ''}.`;
      }

      Logger.action('Dashboard published', { sizeKb: kb, locked: isLocked, serverBacked: publishUrl.startsWith('http') && publishUrl.includes('/publish/') });
      this.toast('🚀 Dashboard published & URL copied to clipboard!', 'success');
    } catch(e) {
      console.error('Publish failed:', e);
      if (status) status.innerHTML = `❌ Publish error: ${this._esc(e.message)}`;
      this.toast('Failed to publish dashboard.', 'error');
    }
  },

  async _loadFromShareHash() {
    const hash = location.hash || '';
    const m = hash.match(/dash=([^&]+)/);
    if (!m) return false;
    try {
      const payload = await PersistenceManager.decodeShare(decodeURIComponent(m[1]));
      
      // Enforce Report Lock Security for published shared link if lock exists
      if (payload.lock) {
        localStorage.setItem(SecretsVault.LOCK, payload.lock);
        const p = prompt('🔒 This published report is passphrase protected. Enter passphrase to view:');
        const ok = p && await SecretsVault.unlockDashboard(p);
        if (!ok) {
          document.body.innerHTML = '<div style="display:flex;height:100vh;align-items:center;justify-content:center;font-family:Inter;color:#a0aec0;font-size:1.1rem;">🔒 Report locked — incorrect passphrase.</div>';
          return false;
        }
      }

      // Restore chat sessions
      if (payload.chat) {
        Object.entries(payload.chat).forEach(([pid, sess]) => {
          PersistenceManager.saveChatSession(pid, sess.messages || []);
        });
      }
      this._loadDashboard(payload.state, payload.sources);
      this.toast('Loaded published dashboard from link.','success');
      return true;
    } catch(e) {
      console.error('Share load failed:', e);
      this.toast('Could not load shared dashboard.','error');
      return false;
    }
  },

  /* ─────────────────────────────────────────────
     PAGES
  ───────────────────────────────────────────── */

  openChatModal() {
    const modal = document.getElementById('chat-modal');
    const history = document.getElementById('chat-history');
    const input = document.getElementById('chat-input');
    
    // Load existing chat session
    const pageId = this.state.currentPageId;
    const existingMessages = PersistenceManager.loadChatSession(pageId);
    
    // Clear and rebuild chat history
    history.innerHTML = '';
    
    // Add existing messages
    existingMessages.forEach(msg => {
      const div = document.createElement('div');
      div.className = `chat-message ${msg.role}`;
      div.innerHTML = `<div class="chat-bubble">${this._esc(msg.content)}</div>`;
      history.appendChild(div);
    });
    
    // Scroll to bottom
    history.scrollTop = history.scrollHeight;
    
    // Focus input
    setTimeout(() => input.focus(), 100);
    
    // Show modal
    modal.classList.add('open');
  },

  closeChatModal() {
    document.getElementById('chat-modal')?.classList.remove('open');
  },

  async sendChatMessage() {
    const input = document.getElementById('chat-input');
    const message = input.value.trim();
    if (!message) return;
    
    const history = document.getElementById('chat-history');
    const pageId = this.state.currentPageId;
    
    // Add user message to UI
    const userDiv = document.createElement('div');
    userDiv.className = 'chat-message user';
    userDiv.innerHTML = `<div class="chat-bubble">${this._esc(message)}</div>`;
    history.appendChild(userDiv);
    
    // Add to persistence
    const existingMessages = PersistenceManager.loadChatSession(pageId);
    existingMessages.push({ role: 'user', content: message, timestamp: Date.now() });
    PersistenceManager.saveChatSession(pageId, existingMessages);
    
    // Clear input
    input.value = '';
    input.style.height = 'auto';
    
    // Scroll to bottom
    history.scrollTop = history.scrollHeight;
    
    // Show loading indicator
    const loadingDiv = document.createElement('div');
    loadingDiv.className = 'chat-message bot loading';
    loadingDiv.innerHTML = '<div class="chat-bubble"><span class="typing-indicator">...</span></div>';
    history.appendChild(loadingDiv);
    history.scrollTop = history.scrollHeight;
    
    try {
      // Get current data source
      const src = DataManager.getSource(this.state.activeSourceId);
      if (!src || !src.data.length) {
        throw new Error('No data loaded. Please load a data source first.');
      }
      
      // Generate AI insights based on the question
      const insights = await InsightsEngine.generate(this.state.activeSourceId, 'heuristic');
      
      // Try LLM-assisted chart planner first if a non-heuristic AI provider + key are configured
      let chartWidget = null;
      const aiProvider = this.state?.settings?.aiProvider || 'heuristic';
      if (aiProvider !== 'heuristic' && typeof InsightsEngine.planChartWithLLM === 'function') {
        const aiKey = typeof this._getAiApiKey === 'function' ? await this._getAiApiKey() : '';
        if (aiKey) {
          const llmIntent = await InsightsEngine.planChartWithLLM(message, src, aiProvider, aiKey);
          if (llmIntent && typeof this._addWidgetDirect === 'function') {
            this._addWidgetDirect(llmIntent.chartType, src.id, llmIntent.config, llmIntent.title);
            chartWidget = { type: llmIntent.chartType, title: llmIntent.title };
          }
        }
      }
      if (!chartWidget) {
        chartWidget = this._applyNaturalLanguageChartIntent(message, src);
      }
      let response = this.generateChatResponse(message, insights, src);
      if (chartWidget) {
        response += ` I added a ${chartWidget.type} chart called "${chartWidget.title}" to the current page.`;
      }
      
      // Remove loading indicator
      loadingDiv.remove();
      
      // Add bot response to UI
      const botDiv = document.createElement('div');
      botDiv.className = 'chat-message bot';
      botDiv.innerHTML = `<div class="chat-bubble">${this._esc(response)}</div>`;
      history.appendChild(botDiv);
      
      // Add to persistence
      existingMessages.push({ role: 'bot', content: response, timestamp: Date.now() });
      PersistenceManager.saveChatSession(pageId, existingMessages);
      
      // Scroll to bottom
      history.scrollTop = history.scrollHeight;
      
    } catch (error) {
      // Remove loading indicator
      loadingDiv.remove();
      
      // Add error message
      const errorDiv = document.createElement('div');
      errorDiv.className = 'chat-message bot';
      errorDiv.innerHTML = `<div class="chat-bubble error">Sorry, I encountered an error: ${this._esc(error.message)}</div>`;
      history.appendChild(errorDiv);
      
      // Add to persistence
      existingMessages.push({ role: 'bot', content: `Error: ${error.message}`, timestamp: Date.now() });
      PersistenceManager.saveChatSession(pageId, existingMessages);
      
      // Scroll to bottom
      history.scrollTop = history.scrollHeight;
    }
  },

  _parseNaturalLanguageChartIntent(question, source) {
    const lowerQuestion = String(question || '').toLowerCase();
    const columns = Array.isArray(source?.columns) ? source.columns : [];
    const normalized = columns.map((c) => ({ raw: c, lower: String(c).toLowerCase() }));
    const groupKeywords = ['region', 'country', 'product', 'category', 'month', 'date', 'year', 'quarter', 'segment', 'state', 'city', 'team', 'channel'];
    const metricAliases = {
      revenue: ['revenue', 'sales', 'amount', 'turnover', 'total sales', 'total revenue'],
      profit: ['profit', 'margin', 'gross profit'],
      cost: ['cost', 'costs', 'expense', 'expenses'],
      count: ['count', 'number', 'records', 'orders', 'customers', 'transactions'],
      average: ['average', 'avg', 'mean']
    };

    const metricField = (() => {
      const numeric = normalized.filter((entry) => {
        const type = source?.types && source.types[entry.raw];
        return type === 'number' || type === 'currency' || type === 'integer';
      });

      const findByAlias = (aliases) => {
        for (const alias of aliases) {
          if (!lowerQuestion.includes(alias)) continue;
          const match = numeric.find((entry) => {
            const value = entry.lower;
            return value.includes(alias) || alias.includes(value) || value.replace(/[_\s-]+/g, '').includes(alias.replace(/[_\s-]+/g, ''));
          });
          if (match) return match.raw;
          const fallback = normalized.find((entry) => entry.lower.includes(alias) || alias.includes(entry.lower));
          if (fallback) return fallback.raw;
        }
        return null;
      };

      for (const [metricName, aliases] of Object.entries(metricAliases)) {
        const direct = findByAlias(aliases);
        if (direct) return direct;
        const metricWord = metricName === 'average' ? 'average' : metricName;
        if (lowerQuestion.includes(metricWord)) {
          const match = numeric.find((entry) => entry.lower.includes(metricWord) || metricWord.includes(entry.lower));
          if (match) return match.raw;
        }
      }

      for (const entry of normalized) {
        if (lowerQuestion.includes(entry.lower) && !groupKeywords.includes(entry.lower)) {
          return entry.raw;
        }
      }
      return numeric[0]?.raw || columns[0] || null;
    })();

    const groupField = (() => {
      const byIndex = lowerQuestion.indexOf(' by ');
      const afterBy = byIndex >= 0 ? lowerQuestion.slice(byIndex + 4).trim() : lowerQuestion;

      for (const keyword of groupKeywords) {
        if (afterBy.includes(keyword) || lowerQuestion.includes(keyword)) {
          const match = normalized.find((entry) => entry.lower.includes(keyword));
          if (match) return match.raw;
        }
      }

      const nonMetric = normalized.filter((entry) => entry.raw !== metricField);
      const stringLike = nonMetric.filter((entry) => {
        const type = source?.types && source.types[entry.raw];
        return type === 'string' || type === 'category';
      });
      return stringLike[0]?.raw || nonMetric[0]?.raw || null;
    })();

    const agg = lowerQuestion.includes('average') || lowerQuestion.includes('mean') || lowerQuestion.includes('avg') ? 'average'
      : lowerQuestion.includes('count') || lowerQuestion.includes('number of') || lowerQuestion.includes('total count') ? 'count'
      : 'sum';

    const chartType = (() => {
      if (lowerQuestion.includes('pie') || lowerQuestion.includes('share') || lowerQuestion.includes('proportion')) return 'pie';
      if (lowerQuestion.includes('trend') || lowerQuestion.includes('over time') || lowerQuestion.includes('month') || lowerQuestion.includes('day') || lowerQuestion.includes('year')) return 'line';
      if (lowerQuestion.includes('compare') || lowerQuestion.includes('top') || lowerQuestion.includes('distribution')) return 'bar';
      return 'bar';
    })();

    return { metricField, groupField, agg, chartType };
  },

  _buildNaturalLanguageChartIntent(question, source) {
    const intent = this._parseNaturalLanguageChartIntent(question, source);
    if (!intent || !intent.metricField || !intent.groupField || !source?.data) return null;
    const title = `${intent.metricField} by ${intent.groupField}`;
    return {
      ...intent,
      title,
      config: {
        dataSourceId: source.id || this.state?.activeSourceId || '',
        xField: intent.groupField,
        yField: intent.metricField,
        aggFn: intent.agg === 'average' ? 'avg' : intent.agg === 'count' ? 'count' : 'sum',
      },
    };
  },

  _applyNaturalLanguageChartIntent(question, source) {
    const intent = this._buildNaturalLanguageChartIntent(question, source);
    if (!intent || !this.state || !Array.isArray(this.state.pages) || !this.getCurrentPage) return false;

    const page = this.getCurrentPage();
    if (!page) return false;
    if (!Array.isArray(page.widgets)) page.widgets = [];

    const size = this._defaultSize ? this._defaultSize() : { w: 6, h: 5 };
    const nextY = page.widgets.length ? Math.max(...page.widgets.map((w) => (w.y || 0) + (w.h || 0))) : 0;
    const pos = (typeof CanvasManager !== 'undefined' && typeof CanvasManager.findNextSlot === 'function')
      ? CanvasManager.findNextSlot(page.widgets, size.w, size.h)
      : { x: 0, y: nextY };
    const widget = {
      id: this._uid ? this._uid() : `nl-${Date.now()}`,
      type: intent.chartType || 'bar',
      title: intent.title || `${intent.metricField} by ${intent.groupField}`,
      x: pos.x,
      y: pos.y,
      w: size.w,
      h: size.h,
      config: {
        ...intent.config,
      },
    };

    page.widgets.push(widget);
    if (this.saveState) this.saveState();
    if (this._renderPage) this._renderPage();
    return widget;
  },

  generateChatResponse(question, insights, source) {
    const lowerQuestion = String(question || '').toLowerCase();
    const intent = this._parseNaturalLanguageChartIntent(question, source);

    if (intent.metricField && intent.groupField && source?.data) {
      const grouped = new Map();
      for (const row of source.data) {
        const key = row[intent.groupField] ?? 'Other';
        const value = Number(row[intent.metricField]);
        if (!grouped.has(key)) grouped.set(key, { total: 0, count: 0 });
        const bucket = grouped.get(key);
        if (!Number.isNaN(value)) {
          bucket.total += value;
          bucket.count += 1;
        }
      }

      const entries = [...grouped.entries()].map(([label, bucket]) => ({
        label,
        value: intent.agg === 'average'
          ? (bucket.count ? bucket.total / bucket.count : 0)
          : intent.agg === 'count' ? bucket.count : bucket.total
      })).sort((a, b) => b.value - a.value);

      if (entries.length) {
        const top = entries.slice(0, 5).map((entry) => `${entry.label}: ${Number(entry.value).toLocaleString(undefined, { maximumFractionDigits: 2 })}`).join(', ');
        const label = intent.agg === 'average' ? `Average ${intent.metricField}` : intent.agg === 'count' ? `Count of ${intent.metricField}` : `${intent.metricField}`;
        return `${label} by ${intent.groupField}: ${top}.`;
      }
    }
    
    // Simple pattern matching for common questions
    if (lowerQuestion.includes('population') && lowerQuestion.includes('country')) {
      const countries = source.data.filter(row => row.Population > 0).sort((a, b) => b.Population - a.Population);
      const top5 = countries.slice(0, 5);
      return `Here are the top 5 most populous countries:\n\n${top5.map(row => `• ${row.Country}: ${row.Population.toLocaleString()} people`).join('\n')}`;
    }
    
    if (lowerQuestion.includes('average') || lowerQuestion.includes('mean')) {
      const numericCols = source.columns.filter(col => source.types[col] === 'number');
      if (numericCols.length > 0) {
        const col = numericCols[0];
        const values = source.data.map(row => Number(row[col])).filter(v => !isNaN(v));
        const avg = values.reduce((a, b) => a + b, 0) / values.length;
        return `The average value for ${col} is ${avg.toFixed(2)}.`;
      }
    }
    
    if (lowerQuestion.includes('continent') || lowerQuestion.includes('region')) {
      const continents = [...new Set(source.data.map(row => row.Continent))];
      return `Found ${continents.length} continents: ${continents.join(', ')}.`;
    }
    
    if (lowerQuestion.includes('growth') || lowerQuestion.includes('rate')) {
      const growthRates = source.data.map(row => Number(row.GrowthRate_Pct)).filter(v => !isNaN(v));
      const avgGrowth = growthRates.reduce((a, b) => a + b, 0) / growthRates.length;
      return `The average growth rate is ${avgGrowth.toFixed(2)}%.`;
    }
    
    if (lowerQuestion.includes('chart') || lowerQuestion.includes('graph')) {
      return `I can help you create charts! You currently have a ${source.data.length} row dataset with ${source.columns.length} columns. What type of chart would you like to see? I can create bar charts, line charts, pie charts, scatter plots, and more.`;
    }
    
    // Default response based on insights
    if (insights && insights.length > 0) {
      const overview = insights.find(i => i.title.includes('Dataset Overview'));
      if (overview) {
        return `Based on your ${source.name} dataset (${source.data.length} rows, ${source.columns.length} columns), here's what I found:\n\n${overview.text}\n\nWhat specific aspect would you like to explore?`;
      }
    }
    
    return `I analyzed your ${source.name} dataset. It contains ${source.data.length} rows and ${source.columns.length} columns including ${source.columns.join(', ')}. What would you like to know about this data?`;
  },

  /** Open the bookmark management modal */
  _openBookmarkModal() {
    this._renderBookmarkList();
    this.openModal('bookmark-modal');
  },

  /**
   * Capture the current view state as a named bookmark.
   * Saves: active page, page filters, cross-filters, active source, slicer values.
   */
  _captureBookmark(name) {
    if (!name || !name.trim()) { this.toast('Enter a bookmark name.', 'error'); return; }
    const page = this.getCurrentPage();
    const bm = {
      id:            this._uid(),
      name:          name.trim(),
      pageId:        this.state.currentPageId,
      filters:       JSON.parse(JSON.stringify(page?.filters || [])),
      crossFilters:  JSON.parse(JSON.stringify(page?.crossFilters || [])),
      activeSourceId: this.state.activeSourceId,
      createdAt:     Date.now(),
    };
    if (!this.state.bookmarks) this.state.bookmarks = [];
    this.state.bookmarks.push(bm);
    this.saveState();
    this._renderBookmarkList();
    this._renderBookmarkBar();
    this.toast(`Bookmark "${bm.name}" saved.`, 'success');
    Logger.action('bookmark-capture', { name: bm.name, pageId: bm.pageId });
  },

  /** Render the inline list of bookmarks inside the modal */
  _renderBookmarkList() {
    const list = document.getElementById('bookmark-list');
    if (!list) return;
    const bms = this.state.bookmarks || [];
    if (!bms.length) {
      list.innerHTML = '<div class="sidebar-empty">No bookmarks yet. Capture your first view above.</div>';
      return;
    }
    list.innerHTML = bms.map((bm, i) => {
      const page = this.state.pages.find(p => p.id === bm.pageId);
      const pageName = page ? page.name : '(deleted page)';
      const date = new Date(bm.createdAt).toLocaleString(undefined, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
      const safeId = this._esc(bm.id);
      return `
        <div class="model-item bm-item" data-bm-id="${safeId}">
          <div class="bm-item-info">
            <span class="bm-item-name">🔖 ${this._escHtml(bm.name || '')}</span>
            <span class="bm-item-meta">${this._escHtml(pageName || '')} · ${date}</span>
          </div>
          <div class="bm-item-actions">
            <button class="btn-secondary bm-apply-btn" style="padding:4px 10px;font-size:0.75rem" data-bm-apply="${safeId}">Apply</button>
            <button class="model-item-del" data-bm-del="${safeId}">✕</button>
          </div>
        </div>`;
    }).join('');
  },

  /** Render the bookmark bar chips in the header */
  _renderBookmarkBar() {
    const bar = document.getElementById('bookmark-bar');
    if (!bar) return;
    const bms = this.state.bookmarks || [];
    if (!bms.length) { bar.innerHTML = ''; return; }
    bar.innerHTML = bms.map(bm =>
      `<button class="bm-chip" data-bm-apply="${this._esc(bm.id)}" title="Apply bookmark: ${this._escHtml(bm.name || '')}">🔖 ${this._escHtml(bm.name || '')}</button>`
    ).join('');
  },

  /** Apply a bookmark — restores page, filters, cross-filters */
  _applyBookmark(id) {
    const bm = (this.state.bookmarks || []).find(b => b.id === id);
    if (!bm) { this.toast('Bookmark not found.', 'error'); return; }
    // Switch to the saved page (if it still exists)
    const targetPage = this.state.pages.find(p => p.id === bm.pageId);
    if (targetPage) {
      this.state.currentPageId = bm.pageId;
      // Restore filters on the page
      targetPage.filters      = JSON.parse(JSON.stringify(bm.filters || []));
      targetPage.crossFilters = JSON.parse(JSON.stringify(bm.crossFilters || []));
    } else {
      this.toast('Bookmarked page was deleted.', 'error');
    }
    if (bm.activeSourceId) this.state.activeSourceId = bm.activeSourceId;
    this.saveState();
    this._renderTabs();
    this._renderPage();
    this._renderSidebar();
    this._renderCrossFilterBar();
    this._renderBookmarkBar();
    this.toast(`Bookmark "${bm.name}" applied.`, 'success');
    Logger.action('bookmark-apply', { name: bm.name });
  },

  /** Delete a bookmark by id */
  _deleteBookmark(id) {
    this.state.bookmarks = (this.state.bookmarks || []).filter(b => b.id !== id);
    this.saveState();
    this._renderBookmarkList();
    this._renderBookmarkBar();
    this.toast('Bookmark deleted.', 'info');
  },

  /** Wire all bookmark modal events */
  _bindBookmarks() {
    const modal = document.getElementById('bookmark-modal');
    if (!modal) return;

    // Capture button
    document.getElementById('bookmark-add-btn')?.addEventListener('click', () => {
      const nameInput = document.getElementById('bookmark-name');
      this._captureBookmark(nameInput?.value || '');
      if (nameInput) nameInput.value = '';
    });

    // Enter key in name field
    document.getElementById('bookmark-name')?.addEventListener('keypress', e => {
      if (e.key === 'Enter') {
        const nameInput = document.getElementById('bookmark-name');
        this._captureBookmark(nameInput?.value || '');
        if (nameInput) nameInput.value = '';
      }
    });

    // Delegated: apply / delete buttons inside bookmark-list
    document.getElementById('bookmark-list')?.addEventListener('click', e => {
      const applyBtn = e.target.closest('[data-bm-apply]');
      if (applyBtn) {
        this._applyBookmark(applyBtn.dataset.bmApply);
        this.closeModal('bookmark-modal');
        return;
      }
      const delBtn = e.target.closest('[data-bm-del]');
      if (delBtn) { this._deleteBookmark(delBtn.dataset.bmDel); return; }
    });

    // Bookmark bar chip clicks (delegated from header)
    document.getElementById('bookmark-bar')?.addEventListener('click', e => {
      const chip = e.target.closest('[data-bm-apply]');
      if (chip) this._applyBookmark(chip.dataset.bmApply);
    });

    // Presentation Mode button inside the modal
    document.getElementById('present-btn')?.addEventListener('click', () => {
      this.closeModal('bookmark-modal');
      this._enterPresentation();
    });

    // Render bookmark bar on boot
    this._renderBookmarkBar();
  },
});
