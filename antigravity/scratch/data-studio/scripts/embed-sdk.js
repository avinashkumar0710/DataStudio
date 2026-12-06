/* ==============================================
   DataStudio — Embedding SDK (PLAT-5) (embed-sdk.js)
   Lightweight client helper for hosting published DataStudio
   dashboards in an iframe and controlling theme / filters.
   ============================================== */
'use strict';

(function (root) {
  const DataStudioEmbed = {
    buildUrl(options = {}) {
      const base = String(options.url || options.reportUrl || '').trim();
      if (!base) throw new Error('DataStudioEmbed requires a valid report url.');
      const urlObj = new URL(base, typeof location !== 'undefined' ? location.href : 'http://127.0.0.1:3000/');
      urlObj.searchParams.set('embed', '1');
      if (options.token) urlObj.searchParams.set('token', String(options.token));
      if (options.theme) urlObj.searchParams.set('theme', String(options.theme));
      return urlObj.toString();
    },

    mount(container, options = {}) {
      const el = typeof container === 'string' && typeof document !== 'undefined'
        ? document.querySelector(container)
        : container;
      if (!el) throw new Error('DataStudioEmbed.mount: container element not found.');

      const targetUrl = this.buildUrl(options);
      const targetOrigin = new URL(targetUrl).origin;
      const doc = el.ownerDocument || document;
      const iframe = doc.createElement('iframe');
      iframe.src = targetUrl;
      iframe.title = String(options.title || 'DataStudio Embedded Dashboard');
      iframe.style.width = String(options.width || '100%');
      iframe.style.height = String(options.height || '640px');
      iframe.style.border = '0';
      iframe.setAttribute('loading', 'lazy');
      el.innerHTML = '';
      el.appendChild(iframe);

      const messageHandler = (evt) => {
        if (evt.source !== iframe.contentWindow) return;
        if (targetOrigin && evt.origin && evt.origin !== targetOrigin) return;
        if (typeof options.onEvent === 'function') options.onEvent(evt.data);
      };
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('message', messageHandler);
      }

      return {
        iframe,
        setFilters(filters = []) {
          if (iframe.contentWindow) {
            iframe.contentWindow.postMessage({ type: 'DS_SET_FILTERS', filters }, targetOrigin);
          }
        },
        setTheme(theme = 'dark') {
          if (iframe.contentWindow) {
            iframe.contentWindow.postMessage({ type: 'DS_SET_THEME', theme }, targetOrigin);
          }
        },
        destroy() {
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('message', messageHandler);
          }
          iframe.remove();
        }
      };
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = DataStudioEmbed;
  root.DataStudioEmbed = DataStudioEmbed;
})(typeof globalThis !== 'undefined' ? globalThis : window);
