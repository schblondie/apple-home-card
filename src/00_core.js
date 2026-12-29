class AppleHomeGridCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._editMode = false;
    this._activeTab = 'all';
    this._activeCat = null;
    this._searchQuery = '';
    this._activeModalTile = null;
    this._modalTab = 'control';
    this._profile = 'desktop';
    this._userId = 'anon';
    this._rendered = false;
    this._showTilePicker = false;
    this._showAllNotifies = false;
    this._ro = null;
    this._logCache = {};
    this._calCache = {};
    this._camTick = Date.now();
    this._camTimer = null;
  }

  connectedCallback() {
    this._startI18n();
    this._ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect?.width || window.innerWidth;
      const next = w >= 900 ? 'desktop' : (w >= 580 ? 'tablet' : 'mobile');
      if (next !== this._profile) {
        this._profile = next;
        if (this._config) { this._loadPrefs(); this._render(); }
        this._scheduleKioskApply();
      }
    });
    this._ro.observe(this);
    this._scheduleKioskApply();
    this._camTimer = setInterval(() => {
      if (this._activeCat === 'cameras') {
        this._camTick = Date.now();
        this._refreshCameras();
      }
    }, 10000);
    this._mediaTimer = setInterval(() => this._tickMedia?.(), 1000);
    this._onHash = () => this._handleDeepLink();
    window.addEventListener('hashchange', this._onHash);
    this._onHashChange = () => { if (this._applyHashTab()) this._render(); };
    window.addEventListener('hashchange', this._onHashChange);
    this._onKeyDown = e => {
      if (e.key !== 'Escape') return;
      const sr = this.shadowRoot;
      const top = sr.querySelector('.img-lightbox, .ctx-backdrop, .cw-backdrop, .guard-backdrop, .sc-save-bg, .hdr-menu-backdrop');
      if (top) { top.remove(); return; }
      if (this._activeModalTile) { this._closeModal(); return; }
      sr.querySelector('.modal-backdrop')?.remove();
    };
    window.addEventListener('keydown', this._onKeyDown);
  }

  disconnectedCallback() {
    if (this._i18nObserver) this._i18nObserver.disconnect();
    if (this._ro) this._ro.disconnect();
    if (this._camTimer) clearInterval(this._camTimer);
    if (this._mediaTimer) clearInterval(this._mediaTimer);
    if (this._onHash) window.removeEventListener('hashchange', this._onHash);
    if (this._onHashChange) window.removeEventListener('hashchange', this._onHashChange);
    if (this._onKeyDown) window.removeEventListener('keydown', this._onKeyDown);
    if (this._kioskTimer) clearTimeout(this._kioskTimer);
    this._closeSceneBrightnessBar?.();
    this._tileIo?.disconnect();
    this._applyKioskMode(false);
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.tiles)) throw new Error('Config requires a "tiles" array.');
    this._config = config;
    const w = this.offsetWidth || window.innerWidth;
    this._profile = w >= 900 ? 'desktop' : (w >= 580 ? 'tablet' : 'mobile');
    this._loadPrefs();
    this._render();
    this._scheduleKioskApply();
  }

  set hass(hass) {
    const uid = hass?.user?.id || 'anon';
    const userChanged = uid !== this._userId;
    this._hass = hass;
    this._setI18nLocale(hass);
    this._userId = uid;
    if (userChanged && this._config) {
      this._loadPrefs();
      this._applyKioskMode(Boolean(this._prefs?.kiosk));
      this._render();
    } else if (!this._rendered) {
      this._render();
    } else {
      this._updateStates();
      if (this._activeModalTile) this._updateModalStates();
    }
    this._syncPrefsFromServer();
    if (!this._deepLinkChecked) {
      this._deepLinkChecked = true;
      if (this._applyHashTab()) this._render();
      this._handleDeepLink();
    }
  }

  _esc(v) {
    return String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  _storageKey() { return `ahgc_v7_${this._config.storage_id || 'home'}_${this._userId}_${this._profile}`; }
  _sharedKey() { return `ahgc_v7_${this._config.storage_id || 'home'}_${this._userId}_shared`; }
  _userKey() { return `ahgc_v7_user_${this._userId}`; }
  _sharedPrefKeys() { return ['customTiles', 'sceneColors', 'colorPresets', 'theme', 'hidden', 'hiddenByTab', 'removedByTab', 'hiddenTabs', 'hiddenScenes', 'tabs', 'remoteVolMode', 'remotePadMode', 'remoteSliders', 'remoteSources', 'kiosk']; }

  _isTileHidden(id, tabId = null) {
    if (tabId) return Boolean(this._prefs.hiddenByTab?.[tabId]?.includes(id));
    return Boolean(this._prefs.hidden?.includes(id));
  }

  _loadUserSettings() {
    try { this._userPrefs = JSON.parse(localStorage.getItem(this._userKey()) || '{}'); } catch { this._userPrefs = {}; }
  }
  _saveUserSettings() {
    try { localStorage.setItem(this._userKey(), JSON.stringify(this._userPrefs)); } catch {}
  }

  _parseSize(sz) {
    if (sz && typeof sz === 'object') return { c: Number(sz.c) || 1, r: Number(sz.r) || 1 };
    const m = String(sz || '1x1').match(/^(\d+)x(\d+)$/i);
    return m ? { c: Number(m[1]), r: Number(m[2]) } : { c: 1, r: 1 };
  }

  _allTiles() {
    const map = new Map();
    for (const t of (this._config.tiles || [])) map.set(t.id, { ...t });
    for (const [id, ov] of Object.entries(this._prefs.customTiles || {})) {
      if (ov && ov._deleted) { map.delete(id); continue; }
      map.set(id, { ...(map.get(id) || {}), ...ov, id });
    }
    return [...map.values()];
  }

  _tileMap() {
    const map = { ...(this._liveDeviceTileMap || {}) };
    for (const t of this._allTiles()) map[t.id] = t;
    return map;
  }

  _getTileSize(tile) {
    const saved = this._prefs.sizes?.[tile.id];
    if (saved) return saved;
    if (this._profile === 'desktop' && tile.desktop_size) return this._parseSize(tile.desktop_size);
    if (this._profile === 'tablet' && tile.tablet_size) return this._parseSize(tile.tablet_size);
    return this._parseSize(tile.size || '1x1');
  }

  _loadPrefs() {
    this._loadUserSettings();
    const cfgVer = Number(this._config.layout_version || 1);
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(this._storageKey()) || 'null'); } catch { stored = null; }

    if (!stored || Number(stored.layout_version || 0) < cfgVer) {
      const defLayout = this._config.default_layouts?.[this._profile] || {};
      this._prefs = {
        layout_version: cfgVer,
        theme: defLayout.theme || this._config.default_theme || 'dark-glass',
        kiosk: Boolean(defLayout.kiosk ?? this._config.default_kiosk),
        tabs: JSON.parse(JSON.stringify(defLayout.tabs || [{ id: 'all', name: 'Overview' }, ...(this._config.tabs || []).filter(t => t.id !== 'all')])),
        dividers: JSON.parse(JSON.stringify(defLayout.dividers || {})),
        sizes: JSON.parse(JSON.stringify(defLayout.sizes || {})),
        positions: JSON.parse(JSON.stringify(defLayout.positions || {})),
        hidden: [...(defLayout.hidden || [])],
        hiddenByTab: defLayout.hiddenByTab ? JSON.parse(JSON.stringify(defLayout.hiddenByTab)) : null,
        customTiles: JSON.parse(JSON.stringify(defLayout.customTiles || {})),
        tabBg: JSON.parse(JSON.stringify(defLayout.tabBg || this._config.tab_backgrounds || {})),
        sceneColors: JSON.parse(JSON.stringify(defLayout.sceneColors || this._config.scene_colors || {})),
        tabItems: defLayout.tabItems ? JSON.parse(JSON.stringify(defLayout.tabItems)) : null
      };
      if (!this._prefs.positions) this._prefs.positions = {};
    } else {
      this._prefs = stored;
    }

    if (!this._prefs.theme) this._prefs.theme = this._config.default_theme || 'dark-glass';
    if (typeof this._prefs.kiosk !== 'boolean') {
      const defLayout = this._config.default_layouts?.[this._profile] || {};
      this._prefs.kiosk = Boolean(defLayout.kiosk ?? this._config.default_kiosk);
    }
    if (!Array.isArray(this._prefs.tabs) || !this._prefs.tabs.length) {
      this._prefs.tabs = [{ id: 'all', name: 'Overview' }, ...(this._config.tabs || []).filter(t => t.id !== 'all')];
    }
    if (!this._prefs.tabs.some(t => t.id === 'all')) this._prefs.tabs.unshift({ id: 'all', name: 'Overview' });
    else this._prefs.tabs.find(t => t.id === 'all').name = 'Overview';
    if (!this._prefs.dividers) this._prefs.dividers = {};
    if (!this._prefs.sizes) this._prefs.sizes = {};
    if (!this._prefs.hidden) this._prefs.hidden = [];
    if (!this._prefs.hiddenByTab || typeof this._prefs.hiddenByTab !== 'object') {
      this._prefs.hiddenByTab = {};
      if (this._prefs.hidden.length) {
        for (const tb of this._prefs.tabs) this._prefs.hiddenByTab[tb.id] = [...this._prefs.hidden];
      }
    }
    if (!this._prefs.removedByTab || typeof this._prefs.removedByTab !== 'object') this._prefs.removedByTab = {};
    if (!this._prefs.customTiles) this._prefs.customTiles = {};
    if (!this._prefs.tabBg) this._prefs.tabBg = {};
    if (!this._prefs.sceneColors) this._prefs.sceneColors = {};

    const allTiles = this._allTiles();
    if (!this._prefs.tabItems) {
      this._prefs.tabItems = {};
      this._prefs.tabItems.all = allTiles.filter(t => !t.exclude_all).map(t => t.id);
      for (const tab of this._prefs.tabs) {
        if (tab.id === 'all') continue;
        this._prefs.tabItems[tab.id] = allTiles
          .filter(t => (Array.isArray(t.tabs) ? t.tabs.includes(tab.id) : t.tab === tab.id))
          .map(t => t.id);
      }
    }
    if (!Array.isArray(this._prefs.tabItems.all)) this._prefs.tabItems.all = [];
    const placedAnywhere = new Set(Object.values(this._prefs.tabItems).flat());
    const removedAll = new Set(this._prefs.removedByTab?.all || []);
    for (const t of allTiles) {
      if (t.exclude_all || (t.only_tab && t.only_tab !== 'all') || removedAll.has(t.id) || placedAnywhere.has(t.id)) continue;
      this._prefs.tabItems.all.push(t.id);
    }
    try {
      const sh = JSON.parse(localStorage.getItem(this._sharedKey()) || 'null');
      if (sh && typeof sh === 'object' && Number(sh.layout_version || 0) >= cfgVer && Number(sh._updatedAt || 0) >= Number(this._prefs._updatedAt || 0)) {
        for (const k of this._sharedPrefKeys()) if (sh[k] !== undefined) this._prefs[k] = sh[k];
      }
    } catch { }
    if (!this._prefs.tabs.some(t => t.id === this._activeTab)) this._activeTab = 'all';
  }

  _extractSharedPrefs() {
    const out = { layout_version: this._prefs.layout_version, _updatedAt: this._prefs._updatedAt || Date.now() };
    for (const k of this._sharedPrefKeys()) if (this._prefs[k] !== undefined) out[k] = this._prefs[k];
    return out;
  }

  _savePrefs() {
    try {
      this._prefs._updatedAt = Date.now();
      localStorage.setItem(this._storageKey(), JSON.stringify(this._prefs));
      localStorage.setItem(this._sharedKey(), JSON.stringify(this._extractSharedPrefs()));
      this._pushPrefsToServer();
    } catch { }
  }

  _resetPrefs() {
    localStorage.removeItem(this._storageKey());
    this._activeTab = 'all';
    this._activeCat = null;
    this._loadPrefs();
    this._prefs._updatedAt = Date.now();
    this._savePrefs();
    this._render();
  }

  _toast(msg, err = false, undoFn = null) {
    this.shadowRoot.querySelector('.toast')?.remove();
    const el = document.createElement('div');
    el.className = 'toast' + (err ? ' err' : '');
    const span = document.createElement('span');
    span.textContent = this._t(msg);
    el.appendChild(span);
    if (typeof undoFn === 'function') {
      const btn = document.createElement('button');
      btn.className = 'toast-undo';
      btn.textContent = this._t('Undo');
      btn.addEventListener('click', () => { el.remove(); undoFn(); });
      el.appendChild(btn);
    }
    this.shadowRoot.appendChild(el);
    setTimeout(() => el.remove(), undoFn ? 5200 : 3200);
  }

  _fire(type, detail = {}) {
    const ev = new Event(type, { bubbles: true, composed: true });
    ev.detail = detail;
    this.dispatchEvent(ev);
  }

  _call(domain, service, data = {}, target = undefined) {
    if (!this._hass) return;
    this._hass.callService(domain, service, data, target);
  }

  _navigate(path) {
    window.history.pushState(null, '', path);
    if (path.startsWith('#')) window.dispatchEvent(new Event('location-changed'));
    else this._fire('location-changed', { replace: false });
  }

  _evalTemplate(tpl, tile) {
    if (!tpl || !this._hass) return '';
    const st = tile.entity ? this._hass.states[tile.entity] : null;
    return String(tpl)
      .replace(/\{\{\s*state\s*\}\}/g, () => st?.state ?? '–')
      .replace(/\{\{\s*attr\.([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => st?.attributes?.[k] ?? '–')
      .replace(/\{\{\s*states\.([a-zA-Z0-9_]+\.[a-zA-Z0-9_]+)\s*\}\}/g, (_, eid) => this._hass.states[eid]?.state ?? '–');
  }

  _hexToRgb(hex) {
    const m = hex.replace('#', '').match(/.{2}/g);
    return m ? m.map(x => parseInt(x, 16)) : [255, 255, 255];
  }

  _handleDeepLink() {
    const m = window.location.hash.match(/#ahgc=([^&]+)/);
    if (!m || !this._hass || !this._config) return;
    const target = decodeURIComponent(m[1]);
    let tile = this._allTiles().find(t =>
      t.entity === target || t.id === target || (Array.isArray(t.entities) && t.entities.includes(target))
    );

    const entityId = tile?.entity || (this._hass.states[target] ? target : null);
    const tabs = this._getEffectiveTabs();
    const areaId = tile ? this._getTileAreaId(tile) : (entityId ? this._getEntityAreaId(entityId) : null);

    let targetTab = null;
    if (tile) {
      const hitTab = tabs.find(tb => tb.id !== 'all' && (this._prefs.tabItems?.[tb.id] || []).includes(tile.id));
      if (hitTab) targetTab = hitTab.id;
    }
    if (!targetTab && areaId) {
      const areaTab = tabs.find(tb => tb.id === `area_${areaId}`);
      if (areaTab) targetTab = areaTab.id;
    }
    if (!targetTab && entityId?.startsWith('person.')) {
      const pTab = tabs.find(tb => /^(people|personen)$/i.test(String(tb.id).replace(/^area_/, '')) || /^(people|personen)$/i.test(String(tb.name || '').trim()));
      if (pTab) targetTab = pTab.id;
    }
    if (!targetTab && tile && (this._prefs.tabItems?.all || []).includes(tile.id)) targetTab = 'all';

    if (!tile && targetTab) {
      this._getTabItems(targetTab);
      tile = Object.values(this._liveDeviceTileMap || {}).find(t => t.entity === target);
    }
    if (!tile && entityId) {
      const st = this._hass.states[entityId];
      tile = {
        id: `dl_${entityId.replace(/[^a-zA-Z0-9_]/g, '_')}`,
        name: st?.attributes?.friendly_name || entityId.split('.')[1],
        entity: entityId,
        room: areaId ? this._hass.areas?.[areaId]?.name : undefined
      };
    }

    if (tile) {
      const needRender = Boolean(this._activeCat) || (targetTab && this._activeTab !== targetTab);
      this._activeCat = null;
      if (targetTab) {
        this._activeTab = targetTab;
        this._scrollTabIntoView = true;
      }
      this._setHashForTab(this._activeTab);
      if (needRender) this._render();
      this._activeModalTile = tile;
      this._modalTab = 'control';
      this._renderModal();
    } else {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }

  _getGridCols() {
    if (this._profile === 'mobile') return Number(this._config.mobile_cols || 2);
    if (this._profile === 'tablet') return Number(this._config.tablet_cols || 4);
    return Number(this._config.desktop_cols || 8);
  }

  getCardSize() { return 8; }
  getGridOptions() { return { columns: 'full' }; }
}
Object.assign(AppleHomeGridCard.prototype, {
  _startI18n() {
    if (!this._i18nTextNodes) this._i18nTextNodes = new WeakMap();
    if (!this._i18nAttributes) this._i18nAttributes = new WeakMap();
    this._i18nObserver = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'characterData') this._translateI18nTextNode(record.target);
        else if (record.type === 'attributes') this._translateI18nAttributes(record.target);
        else for (const node of record.addedNodes) this._translateI18nTree(node);
      }
    });
    this._i18nObserver.observe(this.shadowRoot, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['alt', 'aria-label', 'placeholder', 'title']
    });
    this._setI18nLocale(this._hass);
    this._translateI18nTree(this.shadowRoot);
  },

  _setI18nLocale(hass) {
    const language = String(
      hass?.language ||
      hass?.locale?.language ||
      hass?.user?.language ||
      'en'
    ).toLowerCase().replace('_', '-');
    const locale = language.startsWith('de') ? 'de' : 'en';
    if (locale === this._i18nLocale) return;
    this._i18nLocale = locale;
    this._translateI18nTree(this.shadowRoot);
  },

  _t(message, values = {}) {
    const catalog = AHGC_TRANSLATIONS[this._i18nLocale] || AHGC_TRANSLATIONS.en;
    const messages = catalog?.messages || {};
    let translated = messages[message];
    if (translated === undefined) {
      for (const [source, target] of Object.entries(messages)) {
        const slots = [...source.matchAll(/\{([a-zA-Z0-9_]+)\}/g)];
        if (!slots.length) continue;
        const pattern = source
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\\\{[a-zA-Z0-9_]+\\\}/g, '(.*?)');
        const match = message.match(new RegExp(`^${pattern}$`));
        if (!match) continue;
        translated = target;
        slots.forEach((slot, index) => {
          const value = match[index + 1];
          translated = translated.replace(`{${slot[1]}}`, messages[value] ?? value);
        });
        break;
      }
    }
    translated = translated === undefined ? message : translated;
    return translated.replace(/\{([a-zA-Z0-9_]+)\}/g, (placeholder, key) =>
      values[key] === undefined ? placeholder : String(values[key])
    );
  },

  _translateI18nTree(root) {
    if (!root || !this._i18nTextNodes) return;
    if (root.nodeType === Node.TEXT_NODE) {
      this._translateI18nTextNode(root);
      return;
    }
    if (root.nodeType === Node.ELEMENT_NODE) {
      this._translateI18nAttributes(root);
      if (root.matches('script, style')) return;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) this._translateI18nTextNode(node);
    if (root.querySelectorAll) {
      for (const element of root.querySelectorAll('*')) {
        this._translateI18nAttributes(element);
      }
    }
  },

  _translateI18nTextNode(node) {
    const parent = node.parentElement;
    if (!parent || parent.closest('script, style, [data-i18n-ignore], .tile-name, .mp-eyebrow, .custom-body, .attr-row, .log-row, .auto-name, .device-pill')) return;

    const raw = node.nodeValue || '';
    const previous = this._i18nTextNodes.get(node);
    const source = previous && raw === previous.translated ? previous.source : raw;
    const leading = source.match(/^\s*/)[0];
    const trailing = source.match(/\s*$/)[0];
    const content = source.slice(leading.length, source.length - trailing.length);
    if (!content) return;

    const translated = `${leading}${this._t(content)}${trailing}`;
    this._i18nTextNodes.set(node, { source, translated });
    if (raw !== translated) node.nodeValue = translated;
  },

  _translateI18nAttributes(element) {
    for (const name of ['alt', 'aria-label', 'placeholder', 'title']) {
      if (!element.hasAttribute(name)) continue;
      let states = this._i18nAttributes.get(element);
      if (!states) {
        states = {};
        this._i18nAttributes.set(element, states);
      }
      const raw = element.getAttribute(name);
      const previous = states[name];
      const source = previous && raw === previous.translated ? previous.source : raw;
      const translated = this._t(source);
      states[name] = { source, translated };
      if (raw !== translated) element.setAttribute(name, translated);
    }
  }
});
Object.assign(AppleHomeGridCard.prototype, {
  _getStyles() {
    return `
      <style>
        :host { display: block; width: 100%; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif; }
        .wrap { border-radius: 24px; padding: 18px; box-sizing: border-box; transition: background 0.3s ease; min-height: calc(100dvh - 16px); display: flex; flex-direction: column; }
        @media (max-width: 600px) {
          .wrap { min-height: 100dvh; border-radius: 0; padding-bottom: calc(24px + env(safe-area-inset-bottom, 0px)); }
        }
        input, select, textarea { user-select: text !important; -webkit-user-select: text !important; }
        .search-hidden { display: none !important; }
        .wrap.is-searching .section-grid .tile { grid-column: auto / span 1 !important; grid-row: auto / span 1 !important; }
        .wrap.is-searching .room-tab-header { display: none !important; }

        .theme-dark-glass {
          background: radial-gradient(circle at 15% 10%, #1d2b44 0%, #0f1115 70%); color: #f5f5f7;
          --tile-bg: rgba(44,48,58,0.62); --tile-active-bg: rgba(255,255,255,0.94);
          --tile-active-text: #1c1c1e; --tile-active-sub: rgba(60,60,67,0.72);
          --tile-sub: rgba(235,235,245,0.62); --tile-border: rgba(255,255,255,0.09);
          --pill-bg: rgba(44,48,58,0.78); --sheet-bg: rgba(28,30,36,0.97);
        }
        .theme-light-glass {
          background: linear-gradient(155deg, #dce7f9 0%, #f2f4f8 65%); color: #1c1c1e;
          --tile-bg: rgba(255,255,255,0.58); --tile-active-bg: rgba(255,255,255,0.98);
          --tile-active-text: #1c1c1e; --tile-active-sub: rgba(60,60,67,0.72);
          --tile-sub: rgba(60,60,67,0.62); --tile-border: rgba(255,255,255,0.8);
          --pill-bg: rgba(255,255,255,0.82); --sheet-bg: rgba(245,247,250,0.98);
        }
        .theme-midnight {
          background: #000; color: #f5f5f7;
          --tile-bg: #161618; --tile-active-bg: #2c2c2e; --tile-active-text: #fff;
          --tile-active-sub: rgba(235,235,245,0.75); --tile-sub: rgba(235,235,245,0.55);
          --tile-border: rgba(255,255,255,0.09); --pill-bg: #1c1c1e; --sheet-bg: #1c1c1e;
        }
        .theme-warm {
          background: linear-gradient(155deg, #2d1f2f 0%, #4a2c2a 55%, #1c1821 100%); color: #fff7f0;
          --tile-bg: rgba(255,245,235,0.13); --tile-active-bg: rgba(255,248,240,0.94);
          --tile-active-text: #1f1614; --tile-active-sub: rgba(60,40,35,0.75);
          --tile-sub: rgba(255,235,225,0.65); --tile-border: rgba(255,230,210,0.14);
          --pill-bg: rgba(255,235,220,0.16); --sheet-bg: rgba(38,26,28,0.97);
        }

        .header { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
        .title { font-size: 26px; font-weight: 700; letter-spacing: -0.5px; }
        .hdr-right { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex: 1 1 240px; min-width: 0; flex-wrap: nowrap; }
        .search-in { background: var(--pill-bg); border: 1px solid var(--tile-border); color: inherit; border-radius: 999px; padding: 7px 14px; font-size: 13px; flex: 1 1 140px; min-width: 0; max-width: 280px; box-sizing: border-box; outline: none; transition: max-width 0.15s ease, border-color 0.15s ease; }
        .search-in:focus { border-color: #0a84ff; max-width: 340px; }
        @media (max-width: 600px) {
          .hdr-right { flex: 1 1 100%; }
          .search-in, .search-in:focus { max-width: none; }
        }
        .profile-tag { font-size: 11px; opacity: 0.72; padding: 3px 9px; border-radius: 999px; background: var(--pill-bg); }
        .icon-btn { border: 1px solid var(--tile-border); background: var(--pill-bg); color: inherit; border-radius: 999px; padding: 7px 13px; font-size: 13px; font-weight: 600; cursor: pointer; display: flex; align-items: center; gap: 6px; }
        .icon-btn.active { background: #0a84ff; color: #fff; border-color: transparent; }

        .cat-bar, .scene-bar, .tabs { display: flex; gap: 8px; overflow-x: auto; padding-bottom: 10px; scrollbar-width: none; }
        .cat-bar::-webkit-scrollbar, .scene-bar::-webkit-scrollbar, .tabs::-webkit-scrollbar { display: none; }

        .cat-pill { flex: 0 0 auto; display: flex; align-items: center; gap: 9px; padding: 7px 13px; border-radius: 16px; cursor: pointer; background: var(--pill-bg); border: 1px solid var(--tile-border); color: inherit; text-align: left; }
        .cat-pill.selected { background: #0a84ff; color: #fff; border-color: transparent; }
        .cat-ico { width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(128,128,128,0.22); }
        .cat-pill.lit .cat-ico { background: #ff9f0a; color: #fff; }
        .cat-pill.sec-alert .cat-ico { background: #ff453a; color: #fff; }
        .cat-pill.selected .cat-ico { background: rgba(255,255,255,0.25); color: #fff; }
        .cat-lbl { font-size: 12px; font-weight: 700; line-height: 1.15; }
        .cat-sub { font-size: 11px; opacity: 0.75; line-height: 1.15; }

        .scene-pill { flex: 0 0 auto; display: flex; align-items: center; gap: 9px; padding: 6px 13px 6px 7px; border-radius: 999px; cursor: pointer; background: var(--pill-bg); border: 1px solid var(--tile-border); color: inherit; font-size: 13px; font-weight: 600; transition: transform 0.12s ease, background 0.2s ease, border-color 0.2s ease; }
        .scene-pill:active { transform: scale(0.95); }
        .scene-pill.active { background: #fff; color: #1c1c1e; border-color: transparent; box-shadow: 0 4px 14px rgba(0,0,0,0.24); }
        .theme-light-glass .scene-pill.active { background: #1c1c1e; color: #fff; }
        .hue-orb { position: relative; width: 26px; height: 26px; border-radius: 50%; flex-shrink: 0; border: 1.5px solid rgba(255,255,255,0.45); overflow: hidden; isolation: isolate; transform: translateZ(0); box-sizing: border-box; }
        .hue-orb::after { content: ''; position: absolute; inset: 0; border-radius: 50%; box-shadow: inset 0 0 7px rgba(255,255,255,0.45); pointer-events: none; z-index: 2; }
        .hue-orb img { position: relative; z-index: 1; width: 100%; height: 100%; object-fit: cover; display: block; }
        .hue-orb.big { width: 72px; height: 72px; }
        @keyframes ahgc-spin { to { transform: rotate(360deg); } }
        .hue-orb.is-dyn::before { content: ''; position: absolute; inset: -5px; border-radius: 50%; background: inherit; animation: ahgc-spin 12s linear infinite; z-index: 0; }
        .hue-orb.is-running { box-shadow: 0 0 0 2px #0a84ff, 0 0 12px rgba(10,132,255,0.85) !important; }
        .hue-orb.is-running::before { animation-duration: 3.5s; }

        .tab-btn { flex: 0 0 auto; border: 1px solid var(--tile-border); background: var(--pill-bg); color: inherit; border-radius: 999px; padding: 6px 12px; font-size: 13px; font-weight: 600; cursor: pointer; display: flex; align-items: center; gap: 5px; }
        .tab-btn.active { background: #fff; color: #1c1c1e; border-color: transparent; }
        .tab-btn.tab-drag-over { outline: 2px solid #0a84ff; }
        .tab-mini { border: none; background: rgba(128,128,128,0.35); color: inherit; width: 18px; height: 18px; border-radius: 50%; font-size: 9px; cursor: pointer; display:flex; align-items:center; justify-content:center; padding: 0; }
        .tab-del { border: none; background: rgba(255,69,58,0.9); color: #fff; width: 18px; height: 18px; border-radius: 50%; font-size: 10px; cursor: pointer; display:flex; align-items:center; justify-content:center; }

        .edit-bar { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; margin-bottom: 14px; padding: 10px 12px; border-radius: 16px; background: var(--pill-bg); border: 1px solid var(--tile-border); }
        .edit-input { background: rgba(0,0,0,0.28); border: 1px solid var(--tile-border); color: inherit; border-radius: 999px; padding: 6px 12px; font-size: 12px; width: 125px; outline: none; }
        .theme-pill { border: 1px solid var(--tile-border); background: transparent; color: inherit; border-radius: 999px; padding: 5px 10px; font-size: 12px; cursor: pointer; font-weight: 600; }
        .theme-pill.selected { background: #0a84ff; color: #fff; border-color: transparent; }
        .theme-pill.green { background: #30d158; color: #0b1f10; border-color: transparent; }

        .picker-box { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; padding: 10px; border-radius: 16px; background: var(--pill-bg); border: 1px solid var(--tile-border); }
        .alerts { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
        .alert-pill { display: flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 999px; background: var(--pill-bg); border: 1px solid var(--tile-border); font-size: 13px; font-weight: 600; cursor: pointer; }

        .sections-wrap { display: flex; flex-direction: column; gap: 14px; }
        .section-block { display: flex; flex-direction: column; gap: 10px; }
        .divider-hdr { display: flex; align-items: center; gap: 10px; padding: 4px 2px 0; }
        .divider-title { font-size: 16px; font-weight: 700; opacity: 0.9; }
        .divider-line { flex: 1; height: 1px; background: var(--tile-border); }
        .divider-input { background: var(--pill-bg); border: 1px solid var(--tile-border); color: inherit; border-radius: 10px; padding: 4px 10px; font-size: 14px; font-weight: 700; width: 190px; }

       .section-grid {
          display: grid;
          grid-template-columns: repeat(var(--grid-cols, 8), minmax(0, 1fr));
          grid-auto-rows: 74px;
          gap: 10px;
          min-height: 84px;
          border-radius: 16px;
          position: relative;
        }
        .section-grid.edit-grid {
          padding-bottom: 180px;
          background-image: radial-gradient(rgba(255,255,255,0.14) 1px, transparent 1px);
          background-size: 20px 20px;
        }
          .section-grid.edit-grid .tile {
          touch-action: none;
        }
        .section-grid.empty-edit { border: 1px dashed var(--tile-border); padding: 10px; }
        @media (max-width: 600px) { .section-grid { grid-auto-rows: 70px; gap: 9px; } }

        .tile {
          position: relative; border-radius: 18px; padding: 11px 12px;
          background: var(--tile-bg); border: 1px solid var(--tile-border);
          backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
          cursor: pointer; display: flex; flex-direction: column; justify-content: center; gap: 8px;
          transition: transform 0.14s ease, background 0.2s ease; box-sizing: border-box; overflow: hidden;
          user-select: none; -webkit-user-select: none;
        }
        .tile.is-large { justify-content: flex-start; }
        .tile:active { transform: scale(0.98); }
        .tile.is-active { background: var(--tile-active-bg); color: var(--tile-active-text); }
        .tile.is-alert { border-color: rgba(255,69,58,0.65); }
        .tile.is-hidden { opacity: 0.35; border-style: dashed; }
        .tile.dragging-hidden { display: none !important; }
        .drop-placeholder { border-radius: 18px; border: 2px dashed #0a84ff; background: rgba(10,132,255,0.18); box-sizing: border-box; pointer-events: none; }
        .drag-ghost { position: fixed; z-index: 99999; pointer-events: none; opacity: 0.92; transform: scale(1.04) rotate(0.8deg); box-shadow: 0 22px 48px rgba(0,0,0,0.55); outline: 2px solid #0a84ff; }

        .tile-head { display: flex; align-items: center; gap: 11px; width: 100%; min-width: 0; }
        .icon-circle { flex: 0 0 38px; width: 38px; height: 38px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(128,128,128,0.24); overflow: hidden; cursor: pointer; }
        .icon-circle img { width: 100%; height: 100%; object-fit: cover; }
        .tile-info { min-width: 0; flex: 1; }
        .tile-name { font-size: 14px; font-weight: 600; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .tile-sub { font-size: 12px; color: var(--tile-sub); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .tile-sub.is-marquee { text-overflow: clip; mask-image: linear-gradient(90deg, transparent, #000 8%, #000 92%, transparent); -webkit-mask-image: linear-gradient(90deg, transparent, #000 8%, #000 92%, transparent); }
        .tile-sub .marquee-track { display: inline-block; padding-right: 28px; animation: ahgc-marquee var(--mq-dur, 10s) linear infinite; }
        @keyframes ahgc-marquee { 0%, 12% { transform: translateX(0); } 88%, 100% { transform: translateX(var(--mq-dist, -50%)); } }
        .tile.is-active .tile-sub { color: var(--tile-active-sub); }

        .weather-fc { width: 100%; display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }
        .weather-fc-row { display: grid; grid-template-columns: 74px 28px 1fr auto; align-items: center; gap: 8px; padding: 7px 11px; border-radius: 12px; background: rgba(128,128,128,0.14); font-size: 12.5px; }
        .dyn-preview-bar { display: flex; gap: 8px; align-items: center; justify-content: center; padding: 8px 10px; border-radius: 14px; background: rgba(0,0,0,0.28); border: 1px solid var(--tile-border); min-height: 36px; flex-wrap: wrap; }
        .dyn-prev-dot { width: 24px; height: 24px; border-radius: 50%; border: 1.5px solid rgba(255,255,255,0.45); transition: background 0.35s ease, opacity 0.35s ease, box-shadow 0.35s ease; }
        .cap-tag { font-size: 9px; font-weight: 700; opacity: 0.72; padding: 1px 5px; border-radius: 6px; background: rgba(255,255,255,0.14); text-transform: uppercase; }

        .inline-ctrl { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
        .mini-slider { width: 92px; accent-color: #ff9f0a; cursor: pointer; }
        .q-btn { border: none; border-radius: 10px; padding: 5px 9px; font-size: 12px; font-weight: 700; background: rgba(128,128,128,0.25); color: inherit; cursor: pointer; }
        .q-btn.big { flex: 1; padding: 10px; font-size: 18px; border-radius: 12px; }
        .rich-box { flex: 1; min-height: 0; width: 100%; border-radius: 12px; overflow: hidden; background: rgba(0,0,0,0.2); position: relative; }
        .rich-box img { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
        .ha-map-host { width: 100%; height: 100%; min-height: 76px; border-radius: 12px; overflow: hidden; }
        .ha-map-host.modal-map { height: 240px; }
        .sched-inline { overflow: auto; padding: 4px; background: rgba(0,0,0,0.28); }
        .rich-bar { display: flex; gap: 6px; width: 100%; align-items: center; }
        .rich-chips { display: flex; flex-wrap: wrap; gap: 6px; overflow: hidden; }
        .mini-chip { border: none; border-radius: 999px; padding: 5px 10px; font-size: 11px; font-weight: 600; background: rgba(128,128,128,0.25); color: inherit; cursor: pointer; text-transform: capitalize; }
        .mini-chip.on { background: #ff9f0a; color: #fff; }
        .rich-weather { display: flex; justify-content: space-between; font-size: 12px; opacity: 0.85; padding-top: 4px; }
        .rich-attrs, .trash-list { display: flex; flex-direction: column; gap: 4px; font-size: 12px; overflow: hidden; }
        .attr-row, .trash-row { display: flex; justify-content: space-between; gap: 8px; padding: 3px 7px; border-radius: 8px; background: rgba(128,128,128,0.16); align-items: center; }
        .rich-custom { font-size: 13px; opacity: 0.9; line-height: 1.35; overflow: hidden; }

        /* Animated SVG Energy Flow */
        .energy-svg-wrap { flex: 1; min-height: 0; width: 100%; display: flex; align-items: center; justify-content: center; }
        .energy-svg { width: 100%; height: 100%; max-height: 100%; overflow: visible; }
        @keyframes ahgc-flow { from { stroke-dashoffset: 20; } to { stroke-dashoffset: 0; } }
        @keyframes ahgc-flow-rev { from { stroke-dashoffset: 0; } to { stroke-dashoffset: 20; } }
        .flow-line { fill: none; stroke-width: 2.6; stroke-linecap: round; stroke-dasharray: 4 6; animation: ahgc-flow 0.9s linear infinite; }
        .flow-line.rev { animation-name: ahgc-flow-rev; }
        .flow-line.idle { stroke: rgba(128,128,128,0.25); stroke-dasharray: none; animation: none; stroke-width: 1.5; }
        .app-bar-wrap { width: 100%; }
        .app-bar { height: 6px; border-radius: 999px; background: rgba(128,128,128,0.28); overflow: hidden; margin-top: 4px; }
        .app-bar-fill { height: 100%; background: #0a84ff; transition: width 0.3s ease; }

        /* Vacuum Alert & Consumables */
        .vac-alert { width: 100%; box-sizing: border-box; padding: 8px 12px; border-radius: 12px; background: rgba(255,69,58,0.2); border: 1px solid rgba(255,69,58,0.55); color: #ff6961; font-size: 12px; font-weight: 700; text-align: center; }
        .cons-list { width: 100%; display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 8px; }
        .cons-item { background: rgba(128,128,128,0.14); border-radius: 12px; padding: 8px 10px; font-size: 12px; }
        .cons-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
        .cons-bar { height: 5px; border-radius: 999px; background: rgba(128,128,128,0.25); overflow: hidden; }
        .cons-fill { height: 100%; background: #30d158; }
        .cons-fill.warn { background: #ff9f0a; }
        .cons-fill.crit { background: #ff453a; }

        .cam-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 12px; }
        .cam-card { border-radius: 18px; overflow: hidden; background: var(--tile-bg); border: 1px solid var(--tile-border); cursor: pointer; }
        .cam-card img { width: 100%; aspect-ratio: 16/9; object-fit: cover; display: block; background: #000; }
        .cam-cap { padding: 10px 12px; font-size: 13px; font-weight: 600; display: flex; justify-content: space-between; }
        .log-list { display: flex; flex-direction: column; gap: 6px; max-height: 55vh; overflow-y: auto; }
        .log-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 14px; background: var(--tile-bg); border: 1px solid var(--tile-border); font-size: 13px; }

        .edit-top { position: absolute; top: 5px; right: 5px; display: flex; gap: 4px; z-index: 5; }
        .mini-btn { width: 22px; height: 22px; border-radius: 50%; border: none; background: rgba(0,0,0,0.7); color: #fff; font-size: 11px; cursor: pointer; display:flex; align-items:center; justify-content:center; }
        .resize-handle { position: absolute; right: 4px; bottom: 4px; width: 26px; height: 26px; border-radius: 8px; background: rgba(0,0,0,0.62); color: #fff; display: flex; align-items: center; justify-content: center; cursor: nwse-resize; touch-action: none; z-index: 6; }
        .size-badge { position: absolute; left: 6px; bottom: 5px; font-size: 10px; font-weight: 700; background: rgba(0,0,0,0.58); color: #fff; padding: 2px 6px; border-radius: 6px; z-index: 5; }

        .panel-hdr { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
        .room-tab-header { justify-content: flex-start; }
        .auto-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; }
        .auto-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 14px; border-radius: 18px; background: var(--tile-bg); border: 1px solid var(--tile-border); }
        .auto-row.on { border-color: rgba(48,209,88,0.4); }
        .auto-info { min-width: 0; flex: 1; }
        .auto-name { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .auto-sub { font-size: 11px; opacity: 0.65; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .auto-acts { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
        .ios-switch { width: 44px; height: 26px; border-radius: 999px; border: none; position: relative; background: rgba(128,128,128,0.35); cursor: pointer; transition: background 0.2s; }
        .ios-switch.on { background: #30d158; }
        .ios-switch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: transform 0.2s; }
        .ios-switch.on::after { transform: translateX(18px); }
        .device-pill { font-size: 12px; padding: 5px 11px; border-radius: 999px; background: rgba(10,132,255,0.2); border: 1px solid rgba(10,132,255,0.4); font-weight: 600; }

        .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.6); backdrop-filter: blur(10px); z-index: 50; display: flex; align-items: center; justify-content: center; padding: calc(env(safe-area-inset-top, 0px) + 16px) 16px 16px; box-sizing: border-box; }
        .modal-sheet { width: min(560px, 92vw); max-width: 560px !important; height: min(740px, calc(100dvh - env(safe-area-inset-top, 0px) - 48px)); max-height: calc(100dvh - env(safe-area-inset-top, 0px) - 48px); border-radius: 28px; padding: 20px; background: var(--sheet-bg); border: 1px solid rgba(255,255,255,0.14); box-shadow: 0 24px 60px rgba(0,0,0,0.55); overflow-y: auto; -webkit-overflow-scrolling: touch; box-sizing: border-box; }
        .guard-backdrop .modal-sheet, .cw-backdrop .modal-sheet, .sc-save-bg .modal-sheet { width: min(360px, 92vw); max-width: 360px !important; height: auto; }
        .modal-hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
        .modal-title { font-size: 20px; font-weight: 700; }
        .modal-close { width: 32px; height: 32px; border-radius: 50%; border: none; background: rgba(128,128,128,0.28); color: inherit; font-size: 15px; cursor: pointer; }
        .modal-tabs { display: flex; gap: 5px; margin-bottom: 14px; background: rgba(128,128,128,0.18); padding: 4px; border-radius: 999px; }
        .mtab { flex: 1; border: none; background: transparent; color: inherit; padding: 7px 6px; border-radius: 999px; font-size: 12px; font-weight: 700; cursor: pointer; }
        .mtab.active { background: #fff; color: #1c1c1e; }

        .center-col { display: flex; flex-direction: column; align-items: center; gap: 10px; }
        .big-val { font-size: 36px; font-weight: 700; letter-spacing: -0.5px; }
        .sub-lbl { font-size: 13px; opacity: 0.72; }
        .btn-row { display: flex; gap: 8px; align-items: center; justify-content: center; flex-wrap: wrap; }
        .circle-btn { width: 46px; height: 46px; border-radius: 50%; border: none; background: rgba(128,128,128,0.26); color: inherit; font-size: 18px; cursor: pointer; }
        .circle-btn.on, .pill-action.on { background: #ff9f0a; color: #fff; }
        .pill-action { border: none; border-radius: 999px; padding: 9px 16px; font-size: 13px; font-weight: 600; background: rgba(128,128,128,0.26); color: inherit; cursor: pointer; }

        .v-slider-wrap { width: 96px; height: 220px; border-radius: 28px; background: rgba(128,128,128,0.24); position: relative; overflow: hidden; cursor: ns-resize; touch-action: none; margin: 4px 0 8px; }
        .v-slider-fill { position: absolute; left: 0; right: 0; bottom: 0; background: linear-gradient(180deg, #ffe066, #ff9f0a); }
        .v-slider-ico { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); color: #1c1c1e; pointer-events: none; }

        .modal-list { display: flex; flex-direction: column; gap: 12px; }
        .modal-row { background: rgba(128,128,128,0.14); border-radius: 16px; padding: 12px; display:flex; flex-direction:column; gap:8px; }
        .modal-row-top { display: flex; align-items: center; gap: 10px; }
        .modal-dot { width: 34px; height: 34px; border-radius: 50%; border: none; background: rgba(128,128,128,0.3); color: inherit; cursor: pointer; display:flex; align-items:center; justify-content:center; }
        .modal-dot.on { background: #ff9f0a; color: #fff; }
        .modal-row-name { font-size: 14px; font-weight: 600; }
        .modal-row-sub { font-size: 12px; opacity: 0.7; }
        .apple-slider { width: 100%; accent-color: #ff9f0a; cursor: pointer; }
        .ct-slider { width: 100%; height: 10px; border-radius: 999px; appearance: none; background: linear-gradient(90deg, #ff9f43, #fff4e0, #9bc9ff); cursor: pointer; }
        .swatches { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; align-items: center; margin-top: 6px; }
        .swatch { width: 28px; height: 28px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.4); cursor: pointer; }
        .mini-color { width: 28px; height: 28px; border: none; border-radius: 50%; background: transparent; cursor: pointer; }
        .map-img { width: 100%; max-height: 220px; object-fit: contain; border-radius: 14px; background: rgba(0,0,0,0.3); }
        .dpad { display: grid; grid-template-columns: repeat(3, 52px); gap: 8px; margin-top: 8px; }
        .dpad-btn { height: 44px; border-radius: 14px; border: none; background: rgba(128,128,128,0.25); color: inherit; font-size: 16px; font-weight: 700; cursor: pointer; }
        .dpad-btn.on { background: #0a84ff; color: #fff; }
        .stat-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; width: 100%; margin-top: 8px; }
        .stat-box { background: rgba(128,128,128,0.16); border-radius: 14px; padding: 10px 6px; text-align: center; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }

        .form-grid { display: flex; flex-direction: column; gap: 10px; }
        .act-item { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 12px; background: rgba(128,128,128,0.14); }
        .f-row { display: flex; gap: 8px; }
        .f-lbl { display: flex; flex-direction: column; gap: 4px; font-size: 12px; opacity: 0.9; }
        .f-in { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 11px; border: 1px solid var(--tile-border); background: rgba(128,128,128,0.22); color: inherit; font-size: 13px; }
        .edit-area { width: 100%; height: 240px; box-sizing: border-box; border-radius: 12px; padding: 10px; background: rgba(0,0,0,0.4); color: #eee; font-family: monospace; font-size: 11px; border: 1px solid var(--tile-border); }
        .toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 99999; background: #0a84ff; color: #fff; padding: 10px 18px; border-radius: 999px; font-size: 13px; font-weight: 600; box-shadow: 0 10px 30px rgba(0,0,0,0.4); }
        .toast.err { background: #ff453a; }
        /* iOS Toggle statt Checkbox */
        .ios-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 12px; border-radius: 14px; background: rgba(128,128,128,0.14); font-size: 13px; cursor: pointer; }
        .ios-chk { position: relative; width: 44px; height: 26px; appearance: none; -webkit-appearance: none; background: rgba(128,128,128,0.36); border-radius: 999px; cursor: pointer; transition: background 0.2s; flex-shrink: 0; margin: 0; border: none; }
        .ios-chk:checked { background: #30d158; }
        .ios-chk.danger:checked { background: #ff453a; }
        .ios-chk::after { content: ''; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: transform 0.2s; box-shadow: 0 2px 5px rgba(0,0,0,0.3); }
        .ios-chk:checked::after { transform: translateX(18px); }

        /* Segmented Control (Immer / Anwesend / Abwesend) */
        .seg-ctrl { display: flex; gap: 4px; padding: 3px; border-radius: 12px; background: rgba(128,128,128,0.2); }
        .seg-btn { flex: 1; border: none; background: transparent; color: inherit; padding: 7px 8px; border-radius: 9px; font-size: 12px; font-weight: 600; cursor: pointer; opacity: 0.78; }
        .seg-btn.active { background: #fff; color: #1c1c1e; opacity: 1; box-shadow: 0 2px 6px rgba(0,0,0,0.2); }

        /* Native Apple Glass History Graph */
        .hist-wrap { flex: 1; min-height: 0; width: 100%; display: flex; flex-direction: column; gap: 6px; }
        .hist-svg { width: 100%; height: 100%; min-height: 110px; overflow: visible; }
        .hist-legend { display: flex; flex-wrap: wrap; gap: 8px; font-size: 11px; opacity: 0.9; }
        .hist-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
        .hist-meta { display: flex; justify-content: space-between; font-size: 10px; opacity: 0.58; }
        /* PIN Pad */
        .pin-dots { display: flex; justify-content: center; gap: 12px; margin: 12px 0 18px; }
        .pin-dot { width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.45); transition: background 0.15s; }
        .pin-dot.filled { background: #fff; border-color: #fff; }
        .pin-dot.err { background: #ff453a; border-color: #ff453a; }
        .pin-pad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; max-width: 220px; margin: 0 auto; }
        .pin-key { height: 54px; border-radius: 50%; border: none; background: rgba(128,128,128,0.26); color: inherit; font-size: 20px; font-weight: 600; cursor: pointer; }
        .pin-key:active { background: rgba(255,255,255,0.35); }

        /* Long-Press iOS Context Menu */
        .ctx-backdrop { position: fixed; inset: 0; z-index: 99998; background: rgba(0,0,0,0.35); backdrop-filter: blur(4px); }
        .ctx-menu { position: fixed; width: 210px; border-radius: 18px; overflow: hidden; background: var(--sheet-bg); border: 1px solid rgba(255,255,255,0.16); box-shadow: 0 18px 45px rgba(0,0,0,0.55); display: flex; flex-direction: column; }
        .ctx-title { padding: 10px 14px; font-size: 12px; font-weight: 700; opacity: 0.65; border-bottom: 1px solid var(--tile-border); }
        .ctx-item { border: none; background: transparent; color: inherit; text-align: left; padding: 11px 14px; font-size: 13px; font-weight: 500; cursor: pointer; border-bottom: 1px solid var(--tile-border); }
        .ctx-item:last-child { border-bottom: none; }
        .ctx-item:hover { background: rgba(10,132,255,0.25); }

        /* To-do / Einkaufsliste Widget */
        .todo-wrap { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 6px; width: 100%; }
        .todo-add-row { display: flex; gap: 5px; }
        .todo-in { flex: 1; min-width: 0; padding: 5px 9px; border-radius: 10px; border: 1px solid var(--tile-border); background: rgba(0,0,0,0.22); color: inherit; font-size: 12px; outline: none; }
        .todo-items { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
        .todo-row { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: 10px; background: rgba(128,128,128,0.16); font-size: 12px; cursor: pointer; }
        .todo-chk { width: 14px; height: 14px; border-radius: 50%; border: 1.8px solid rgba(255,255,255,0.55); flex-shrink: 0; }
        .todo-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        /* Raum-Kopfzeilen-Status */
        .room-status { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; opacity: 0.85; padding: 3px 10px; border-radius: 999px; background: var(--pill-bg); border: 1px solid var(--tile-border); }
        .room-off-btn { border: none; border-radius: 999px; padding: 2px 9px; font-size: 11px; font-weight: 700; background: #ff9f0a; color: #fff; cursor: pointer; }
        /* Mobile: Anpassen nur Stift */
        @media (max-width: 600px) {
          .edit-lbl { display: none; }
          .icon-btn.edit-toggle { padding: 7px 10px; }
        }

        /* Modal Tabs nur Symbole */
        .mtab { display: flex; align-items: center; justify-content: center; padding: 8px 6px; }

        /* Graph Hover/Touch Tooltip */
        .hist-stage { position: relative; width: 100%; flex: 1; min-height: 115px; touch-action: none; }
        .hist-tip {
          position: absolute; top: 4px; left: 8px; z-index: 4; pointer-events: none;
          background: rgba(18,20,26,0.92); color: #fff; border: 1px solid rgba(255,255,255,0.16);
          border-radius: 10px; padding: 5px 8px; font-size: 11px; line-height: 1.35;
          display: none; backdrop-filter: blur(8px); white-space: nowrap;
        }
        .hist-tip.show { display: block; }

        /* Staubsauger Raumreinigung */
        .vac-rooms { width: 100%; display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; margin-top: 6px; }
        .vac-room-btn {
          border: 1px solid var(--tile-border); background: rgba(128,128,128,0.2); color: inherit;
          border-radius: 999px; padding: 5px 11px; font-size: 12px; font-weight: 600; cursor: pointer;
        }
        .vac-room-btn.sel { background: #0a84ff; color: #fff; border-color: transparent; }
        .room-vac-btn {
          border: none; border-radius: 999px; padding: 2px 8px; font-size: 11px; font-weight: 700;
          background: #0a84ff; color: #fff; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;
        }
        .vac-actions { display: flex; justify-content: center; gap: 14px; margin: 4px 0; }
        .vac-act-wrap { display: flex; flex-direction: column; align-items: center; gap: 4px; font-size: 11px; opacity: 0.8; }
        .vac-section-lbl { width: 100%; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px; opacity: 0.55; margin-top: 6px; text-align: left; }
        .vac-details { width: 100%; margin-top: 6px; background: rgba(128,128,128,0.12); border-radius: 14px; padding: 8px 12px; box-sizing: border-box; }
        .vac-details summary { cursor: pointer; font-size: 12px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; list-style: none; }
        .vac-details summary::-webkit-details-marker { display: none; }
        .vac-warn-badge { background: #ff453a; color: #fff; font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px; }
        /* Zoom & Pan Map/Kamera */
        .map-zoom-wrap { position: relative; width: 100%; height: 220px; border-radius: 14px; overflow: hidden; background: rgba(0,0,0,0.35); touch-action: none; cursor: grab; }
        .map-zoom-wrap.grabbing { cursor: grabbing; }
        .map-zoom-wrap img { width: 100%; height: 100%; object-fit: contain; transform-origin: center center; pointer-events: none; user-select: none; will-change: transform; }
        .map-zoom-ctrls { position: absolute; top: 8px; right: 8px; display: flex; gap: 4px; z-index: 3; }
        .map-zbtn { width: 28px; height: 28px; border-radius: 50%; border: none; background: rgba(18,20,26,0.78); color: #fff; font-size: 13px; font-weight: 700; cursor: pointer; backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; }
        .img-lightbox { position: fixed; inset: 0; z-index: 100000; background: rgba(0,0,0,0.92); backdrop-filter: blur(12px); display: flex; flex-direction: column; padding: 14px; box-sizing: border-box; }
        .img-lightbox .map-zoom-wrap { flex: 1; height: auto; background: transparent; }
        /* Status-Badges oben rechts (Uhr + Glocke) */
        .tile-badges { position: absolute !important; top: 7px; right: 8px; display: flex; gap: 4px; pointer-events: none; z-index: 4; }
        .edit-top, .size-badge, .resize-handle { position: absolute !important; }
        .t-badge {
          width: 18px; height: 18px; border-radius: 50%;
          display: flex; align-items: center; justify-content: center;
          background: rgba(128,128,128,0.28); color: inherit; opacity: 0.85;
        }
        .t-badge.sched { color: #0a84ff; background: rgba(10,132,255,0.18); }
        .t-badge.notif { color: #ff9f0a; background: rgba(255,159,10,0.2); }
        .t-badge.auto { color: #bf5af2; background: rgba(191,90,242,0.2); }
        .tile.is-active .t-badge { background: rgba(0,0,0,0.08); }

        /* Binary / Switch Zeitplan-UI (Apple-Style) */
        .bsched-wrap { display: flex; flex-direction: column; gap: 10px; width: 100%; }
        .bsched-hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .bsched-list { display: flex; flex-direction: column; gap: 8px; }
        .bsched-row {
          display: flex; align-items: center; gap: 8px; padding: 9px 11px;
          border-radius: 14px; background: rgba(128,128,128,0.14); flex-wrap: wrap;
        }
        .bsched-time {
          background: rgba(0,0,0,0.26); border: 1px solid var(--tile-border); color: inherit;
          border-radius: 10px; padding: 5px 8px; font-size: 13px; font-weight: 600;
        }
        .bsched-days { display: flex; gap: 4px; margin-left: auto; }
        .bsched-day {
          width: 26px; height: 26px; border-radius: 50%; border: 1px solid var(--tile-border);
          background: transparent; color: inherit; font-size: 11px; font-weight: 700; cursor: pointer;
        }
        .bsched-day.on { background: #0a84ff; color: #fff; border-color: transparent; }
        .cat-bar, .scene-bar, .tabs {
          display: flex; gap: 8px; overflow-x: auto; overflow-y: hidden;
          padding-bottom: 10px; scrollbar-width: none;
          -webkit-overflow-scrolling: touch; touch-action: pan-x;
          overscroll-behavior-x: contain;
        }
        .cat-bar::-webkit-scrollbar, .scene-bar::-webkit-scrollbar, .tabs::-webkit-scrollbar { display: none; }
        .tab-btn.is-hidden { opacity: 0.42; border-style: dashed; }
        /* Apple Home Color Wheel */
        .apple-color-btn {
          width: 28px; height: 28px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.85);
          cursor: pointer; flex-shrink: 0; padding: 0; box-shadow: 0 2px 6px rgba(0,0,0,0.35);
          background: conic-gradient(#ff3b30, #ff9500, #ffcc00, #34c759, #007aff, #af52de, #ff3b30);
        }
        .cw-wheel {
          position: relative; width: 220px; height: 220px; border-radius: 50%;
          touch-action: none; cursor: crosshair; margin: 10px auto;
          box-shadow: 0 8px 24px rgba(0,0,0,0.4), inset 0 0 0 1px rgba(255,255,255,0.18);
        }
        .cw-wheel.rgb {
          background: radial-gradient(circle, #fff 0%, rgba(255,255,255,0) 70%),
                      conic-gradient(from 90deg, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000);
        }
        .cw-wheel.ct {
          background: linear-gradient(180deg, #cfe0ff 0%, #fff6ea 50%, #ff9b3d 100%);
        }
        .cw-thumb {
          position: absolute; width: 24px; height: 24px; border-radius: 50%;
          border: 3px solid #fff; box-shadow: 0 2px 8px rgba(0,0,0,0.5);
          transform: translate(-50%, -50%); pointer-events: none; left: 50%; top: 50%;
        }
        .cw-pin {
          position: absolute; width: 28px; height: 28px; border-radius: 50%;
          border: 2.5px solid #fff; box-shadow: 0 2px 8px rgba(0,0,0,0.55);
          transform: translate(-50%, -50%); cursor: grab; touch-action: none;
          display: flex; align-items: center; justify-content: center;
          font-size: 9px; font-weight: 800; color: #fff; text-shadow: 0 1px 2px rgba(0,0,0,0.85);
          user-select: none; -webkit-user-select: none; z-index: 2;
        }
        .cw-pin.active { transform: translate(-50%, -50%) scale(1.22); z-index: 4; }
        .cw-pin.off { opacity: 0.45; border-style: dashed; }
        .swatch.add {
          background: rgba(128,128,128,0.22); border: 1.5px dashed rgba(255,255,255,0.45);
          color: inherit; font-size: 16px; font-weight: 700; display: inline-flex;
          align-items: center; justify-content: center; line-height: 1;
        }
        .ef-flow-rev { animation-direction: reverse !important; }
        /* Add-Tile Wizard + Native HA Picker */
        .modal-sheet.theme-dark-glass, .modal-sheet.theme-midnight, .modal-sheet.theme-warm {
          --primary-text-color: #f5f5f7;
          --secondary-text-color: rgba(235,235,245,0.65);
          --card-background-color: #1c1e24;
        }
        .modal-sheet.theme-light-glass {
          --primary-text-color: #1c1c1e;
          --secondary-text-color: rgba(60,60,67,0.65);
          --card-background-color: #f5f7fa;
        }
        ha-entity-picker {
          display: block;
          width: 100%;
          --mdc-text-field-fill-color: rgba(128,128,128,0.18);
          --mdc-text-field-ink-color: var(--primary-text-color);
          --mdc-text-field-label-ink-color: var(--secondary-text-color);
        }
        .wiz-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
        .wiz-card {
          display: flex; flex-direction: column; align-items: flex-start; gap: 6px;
          padding: 12px; border-radius: 16px; text-align: left; cursor: pointer;
          background: rgba(128,128,128,0.16); border: 1px solid var(--tile-border); color: inherit;
          transition: transform 0.12s ease, background 0.15s ease;
        }
        .wiz-card:active { transform: scale(0.97); }
        .wiz-card:hover { background: rgba(10,132,255,0.2); border-color: rgba(10,132,255,0.45); }
        .wiz-card-ico { width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(10,132,255,0.22); color: #0a84ff; }
        .wiz-card-ttl { font-size: 13px; font-weight: 700; line-height: 1.2; }
        .wiz-card-sub { font-size: 11px; opacity: 0.68; line-height: 1.25; }
        .wiz-chips { display: flex; flex-wrap: wrap; gap: 6px; }
        .wiz-chip {
          display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px;
          border-radius: 999px; background: rgba(10,132,255,0.22); border: 1px solid rgba(10,132,255,0.45);
          font-size: 12px; font-weight: 600;
        }
        .wiz-chip button { border: none; background: transparent; color: inherit; cursor: pointer; padding: 0; font-size: 12px; opacity: 0.8; }
        .wiz-fb-list {
          max-height: 180px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px;
          margin-top: 6px; padding: 4px; border-radius: 12px; background: rgba(0,0,0,0.24);
        }
        .wiz-fb-item {
          border: none; background: transparent; color: inherit; text-align: left;
          padding: 7px 9px; border-radius: 9px; cursor: pointer; display: flex; flex-direction: column;
        }
        .wiz-fb-item:hover { background: rgba(10,132,255,0.25); }
        .wiz-fb-item small { font-size: 10px; opacity: 0.6; }

        /* Conditional visibility */
        .cond-hidden { display: none !important; }

        /* Undo toast */
        .toast { display: flex; align-items: center; gap: 10px; }
        .toast-undo { border: none; background: rgba(255,255,255,0.22); color: #fff; border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 700; cursor: pointer; }

        /* Floating Scene Brightness Bar */
        @keyframes ahgc-bri-up { from { opacity: 0; transform: translate(-50%, 18px); } to { opacity: 1; transform: translate(-50%, 0); } }
        .scene-bri-bar {
          position: fixed; bottom: calc(20px + env(safe-area-inset-bottom, 0px)); left: 50%; transform: translateX(-50%);
          z-index: 99998; width: min(390px, calc(100vw - 28px)); box-sizing: border-box;
          padding: 11px 14px; border-radius: 22px; background: var(--sheet-bg); color: inherit;
          border: 1px solid rgba(255,255,255,0.16); box-shadow: 0 16px 40px rgba(0,0,0,0.48);
          backdrop-filter: blur(22px); -webkit-backdrop-filter: blur(22px);
          display: flex; flex-direction: column; gap: 9px;
          animation: ahgc-bri-up 0.2s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .theme-light-glass.scene-bri-bar { border-color: rgba(0,0,0,0.12); box-shadow: 0 14px 34px rgba(0,0,0,0.18); }
        .scene-bri-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .scene-bri-info { display: flex; align-items: center; gap: 8px; min-width: 0; }
        .scene-bri-name { font-size: 13px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .scene-bri-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
        .scene-bri-pct { font-size: 12px; font-weight: 700; opacity: 0.78; font-variant-numeric: tabular-nums; min-width: 34px; text-align: right; }
        .scene-bri-close { width: 24px; height: 24px; border-radius: 50%; border: none; background: rgba(128,128,128,0.26); color: inherit; font-size: 12px; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 0; }
        .scene-bri-slider {
          -webkit-appearance: none; appearance: none; width: 100%; height: 7px; border-radius: 999px; outline: none; cursor: pointer;
          background: linear-gradient(90deg, #ff9f0a var(--val, 100%), rgba(128,128,128,0.28) var(--val, 100%));
        }
        .scene-bri-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 2px 6px rgba(0,0,0,0.4); }
        .scene-bri-slider::-moz-range-thumb { width: 18px; height: 18px; border: none; border-radius: 50%; background: #fff; box-shadow: 0 2px 6px rgba(0,0,0,0.4); }

        /* On-tile slide dimming fill & light tint */
        .tile.is-active[data-tinted="1"] { box-shadow: inset 0 0 0 1px var(--tile-tint, transparent), 0 6px 20px -10px var(--tile-tint, transparent); }
        .tile-fill { position: absolute; inset: 0 auto 0 0; width: 0%; background: var(--tile-tint, rgba(255,159,10,0.22)); opacity: 0.22; pointer-events: none; transition: width 0.12s ease; z-index: 0; }
        .tile.is-sliding .tile-fill { opacity: 0.36; transition: none; }
        .tile.is-active .tile-fill { opacity: 0.16; }
        .tile > .tile-head, .tile > .rich-box, .tile > .rich-bar, .tile > .rich-chips, .tile > .rich-weather, .tile > .rich-attrs, .tile > .trash-list, .tile > .rich-custom, .tile > .energy-svg-wrap, .tile > .hist-wrap, .tile > .todo-wrap, .tile > .app-bar-wrap, .tile > .apple-slider { position: relative; z-index: 1; }

        /* Apple Now Playing Media Tile */
        .icon-circle.is-art { border-radius: 10px; box-shadow: 0 3px 10px rgba(0,0,0,0.32); }
        .tile.is-large.is-media .icon-circle.is-art { flex: 0 0 48px; width: 48px; height: 48px; border-radius: 11px; box-shadow: 0 5px 16px rgba(0,0,0,0.4); }
        .tile.is-xl.is-media .icon-circle.is-art { flex: 0 0 72px; width: 72px; height: 72px; border-radius: 14px; }
        .tile.is-xl.is-media .tile-name { font-size: 16px; }
        .tile.is-xl.is-media .tile-sub { font-size: 13px; }
        .tile-media-bg { position: absolute; inset: 0; background-size: cover; background-position: center; filter: blur(28px) saturate(1.7) brightness(0.62); transform: scale(1.28); opacity: 0; transition: opacity 0.3s ease; pointer-events: none; z-index: 0; }
        .tile-media-bg::after { content: ''; position: absolute; inset: 0; background: linear-gradient(180deg, rgba(16,18,24,0.34) 0%, rgba(16,18,24,0.62) 100%); }
        .tile-media-bg.show { opacity: 1; }
        .tile.has-cover-bg { background: #141418 !important; color: #fff !important; border-color: rgba(255,255,255,0.16); }
        .tile.has-cover-bg .tile-sub { color: rgba(255,255,255,0.74) !important; }
        .tile.is-large.is-media { padding: 12px 14px; justify-content: space-between; gap: 6px; }
        .mp-eyebrow { font-size: 10.5px; font-weight: 600; opacity: 0.68; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 1px; display: none; }
        .mp-eyebrow.show { display: block; }
        .mp-tile-prog { position: relative; z-index: 1; width: 100%; height: 3px; border-radius: 999px; background: rgba(255,255,255,0.22); overflow: hidden; display: none; margin: 2px 0; }
        .mp-tile-prog.show { display: block; }
        .mp-tile-prog > div { height: 100%; background: rgba(255,255,255,0.92); border-radius: 999px; width: 0%; transition: width 0.4s linear; }
        .tile.is-active:not(.has-cover-bg) .mp-tile-prog { background: rgba(0,0,0,0.14); }
        .tile.is-active:not(.has-cover-bg) .mp-tile-prog > div { background: #1c1c1e; }
        .mp-tile-bar { position: relative; z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; margin-top: auto; }
        .mp-tile-trans { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
        .mp-ico-btn { border: none; background: transparent; color: inherit; width: 32px; height: 32px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; transition: transform 0.12s ease, background 0.15s ease; }
        .mp-ico-btn:hover { background: rgba(255,255,255,0.14); }
        .mp-ico-btn:active { transform: scale(0.86); background: rgba(255,255,255,0.22); }
        .mp-ico-btn.play { width: 36px; height: 36px; }
        .tile.is-active:not(.has-cover-bg) .mp-ico-btn:hover { background: rgba(0,0,0,0.08); }
        .mp-tile-vol { display: flex; align-items: center; gap: 7px; flex: 1; min-width: 72px; }
        .glass-slider { -webkit-appearance: none; appearance: none; width: 100%; height: 5px; border-radius: 999px; outline: none; cursor: pointer; background: linear-gradient(90deg, rgba(255,255,255,0.92) var(--val, 0%), rgba(255,255,255,0.24) var(--val, 0%)); }
        .glass-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 13px; height: 13px; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.4); transition: transform 0.12s ease; }
        .glass-slider:active::-webkit-slider-thumb { transform: scale(1.22); }
        .glass-slider::-moz-range-thumb { width: 13px; height: 13px; border: none; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.4); }
        .tile.is-active:not(.has-cover-bg) .glass-slider { background: linear-gradient(90deg, rgba(28,28,30,0.82) var(--val, 0%), rgba(28,28,30,0.18) var(--val, 0%)); }
        .tile-media-prog { position: absolute; left: 10px; right: 10px; bottom: 5px; height: 3px; border-radius: 999px; background: rgba(255,255,255,0.22); overflow: hidden; display: none; pointer-events: none; z-index: 2; }
        .tile-media-prog.show { display: block; }
        .tile-media-prog > div { height: 100%; background: #fff; width: 0%; transition: width 0.4s linear; }
        .tile.is-active:not(.has-cover-bg) .tile-media-prog { background: rgba(0,0,0,0.14); }
        .tile.is-active:not(.has-cover-bg) .tile-media-prog > div { background: #bf5af2; }

        /* Edit mode iOS jiggle */
        @keyframes ahgc-jiggle { 0%,100% { transform: rotate(-0.6deg); } 50% { transform: rotate(0.6deg); } }
        .section-grid.edit-grid .tile:not(.dragging-hidden) { animation: ahgc-jiggle 0.32s ease-in-out infinite; }
        .section-grid.edit-grid .tile:nth-child(2n) { animation-delay: 0.09s; }
        .section-grid.edit-grid .tile:nth-child(3n) { animation-delay: 0.17s; }

        /* Context menu popped tile & inline quick bar */
        .tile.ctx-popped { transform: scale(1.05) !important; z-index: 99999 !important; box-shadow: 0 18px 42px rgba(0,0,0,0.55); }
        .ctx-quick { padding: 10px 14px; border-bottom: 1px solid var(--tile-border); display: flex; flex-direction: column; gap: 6px; }
        .ctx-quick-lbl { display: flex; justify-content: space-between; font-size: 11px; opacity: 0.72; font-weight: 600; }

        /* PIN wrong shake */
        @keyframes ahgc-shake { 0%,100%{transform:translateX(0)} 20%{transform:translateX(-8px)} 40%{transform:translateX(8px)} 60%{transform:translateX(-6px)} 80%{transform:translateX(6px)} }
        .pin-dots.shake { animation: ahgc-shake 0.38s ease; }

        /* Mobile Bottom Sheets */
        .sheet-grabber { display: none; width: 38px; height: 4px; border-radius: 999px; background: rgba(128,128,128,0.45); margin: -8px auto 12px; }
        @keyframes ahgc-sheet-up { from { transform: translateY(100%); } to { transform: translateY(0); } }
        @media (max-width: 600px) {
          .modal-backdrop { align-items: flex-end; padding: calc(env(safe-area-inset-top, 0px) + 56px) 0 0; }
          .modal-sheet { width: 100% !important; max-width: 100% !important; height: calc(100dvh - env(safe-area-inset-top, 0px) - 56px); max-height: calc(100dvh - env(safe-area-inset-top, 0px) - 56px); border-radius: 26px 26px 0 0; padding-bottom: calc(22px + env(safe-area-inset-bottom, 0px)); }
          .modal-sheet.is-opening { animation: ahgc-sheet-up 0.24s cubic-bezier(0.22, 1, 0.36, 1); }
          .guard-backdrop .modal-sheet, .cw-backdrop .modal-sheet, .sc-save-bg .modal-sheet { height: auto; max-height: calc(100dvh - env(safe-area-inset-top, 0px) - 64px); }
          .sheet-grabber { display: block; }
        }

        /* Apple Climate Arc Dial */
        .dial-wrap { position: relative; width: 224px; height: 224px; touch-action: none; user-select: none; margin: 2px auto; }
        .dial-svg { width: 100%; height: 100%; overflow: visible; }
        .dial-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; pointer-events: none; text-align: center; }

        /* Slide to Unlock / Open */
        .slide-track { position: relative; width: 100%; max-width: 280px; height: 50px; border-radius: 999px; background: rgba(128,128,128,0.24); border: 1px solid var(--tile-border); overflow: hidden; touch-action: none; user-select: none; display: flex; align-items: center; justify-content: center; margin-top: 8px; }
        .slide-track-lbl { font-size: 13px; font-weight: 600; opacity: 0.72; pointer-events: none; }
        .slide-knob { position: absolute; left: 4px; top: 4px; width: 42px; height: 42px; border-radius: 50%; background: #fff; color: #1c1c1e; display: flex; align-items: center; justify-content: center; font-size: 18px; font-weight: 700; cursor: grab; box-shadow: 0 3px 10px rgba(0,0,0,0.35); }
        .slide-track.unlocked .slide-knob { background: #30d158; color: #fff; }

        /* Apple Header + / ... Popover Menu */
        .hdr-menu-backdrop { position: fixed; inset: 0; z-index: 99997; }
        .hdr-menu { position: fixed; min-width: 215px; border-radius: 16px; overflow: hidden; background: var(--sheet-bg); border: 1px solid rgba(255,255,255,0.16); box-shadow: 0 18px 45px rgba(0,0,0,0.55); display: flex; flex-direction: column; backdrop-filter: blur(18px); }
        .hdr-menu-sec { padding: 7px 14px 4px; font-size: 11px; font-weight: 700; opacity: 0.55; text-transform: uppercase; letter-spacing: 0.4px; }
        .hdr-circle-btn { flex-shrink: 0; width: 34px; height: 34px; border-radius: 50%; border: 1px solid var(--tile-border); background: var(--pill-bg); color: inherit; cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 17px; font-weight: 600; padding: 0; }
        .hdr-right .icon-btn { flex-shrink: 0; }
        .hdr-circle-btn.active { background: #0a84ff; color: #fff; border-color: transparent; }

        /* Native Icon Picker inside dark/light modal */
        ha-icon-picker { display: block; width: 100%; --mdc-text-field-fill-color: rgba(128,128,128,0.18); --mdc-text-field-ink-color: var(--primary-text-color); }

        /* Live camera stream modal */
        .cam-stream-box { width: 100%; aspect-ratio: 16/9; border-radius: 16px; overflow: hidden; background: #000; }
        .cam-stream-box ha-camera-stream { display: block; width: 100%; height: 100%; }

        /* Media Player Modal Cover & Seek */
        .mp-art-wrap { width: 196px; height: 196px; border-radius: 18px; overflow: hidden; background: rgba(128,128,128,0.2); box-shadow: 0 14px 36px rgba(0,0,0,0.45); margin: 2px 0 4px; flex-shrink: 0; }
        .mp-art-wrap.compact { width: 92px; height: 92px; border-radius: 14px; }
        .mp-art { width: 100%; height: 100%; object-fit: cover; display: block; }
        .mp-title { font-size: 17px; font-weight: 700; text-align: center; line-height: 1.25; }
        .mp-artist { font-size: 13px; opacity: 0.7; text-align: center; margin-top: -6px; }
        .mp-prog-wrap { width: 100%; display: flex; flex-direction: column; gap: 3px; margin: 2px 0; }
        .mp-times { display: flex; justify-content: space-between; font-size: 11px; opacity: 0.65; font-variant-numeric: tabular-nums; }

        /* Native Remote (Touchpad + Sliders + Room Lights) */
        .rem-shell { width: 100%; display: flex; flex-direction: column; gap: 12px; }
        .rem-top-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
        .rem-touchpad {
          position: relative; width: 100%; height: 196px; border-radius: 26px;
          background: radial-gradient(circle at 50% 42%, rgba(255,255,255,0.14), rgba(128,128,128,0.12));
          border: 1px solid rgba(255,255,255,0.16); box-shadow: inset 0 1px 0 rgba(255,255,255,0.18);
          touch-action: none; user-select: none; cursor: grab; overflow: hidden;
          display: flex; align-items: center; justify-content: center;
        }
        .rem-touchpad:active { cursor: grabbing; background: radial-gradient(circle at 50% 42%, rgba(255,255,255,0.19), rgba(128,128,128,0.16)); }
        .rem-pad-ring {
          width: 68px; height: 68px; border-radius: 50%;
          border: 1.5px solid rgba(255,255,255,0.18); pointer-events: none;
          display: flex; align-items: center; justify-content: center;
          font-size: 11px; font-weight: 700; letter-spacing: 0.5px; opacity: 0.45;
        }
        .rem-pad-dot { position: absolute; width: 5px; height: 5px; border-radius: 50%; background: rgba(255,255,255,0.32); pointer-events: none; }
        .rem-pad-dot.u { top: 14px; left: 50%; transform: translateX(-50%); }
        .rem-pad-dot.d { bottom: 14px; left: 50%; transform: translateX(-50%); }
        .rem-pad-dot.l { left: 16px; top: 50%; transform: translateY(-50%); }
        .rem-pad-dot.r { right: 16px; top: 50%; transform: translateY(-50%); }
        .rem-pad-ripple {
          position: absolute; width: 44px; height: 44px; border-radius: 50%;
          background: rgba(255,255,255,0.28); transform: translate(-50%, -50%) scale(0.4);
          pointer-events: none; animation: ahgc-pad-rip 0.35s ease-out forwards;
        }
        @keyframes ahgc-pad-rip { to { transform: translate(-50%, -50%) scale(1.8); opacity: 0; } }
        .rem-nav-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
        .rem-key {
          height: 44px; border-radius: 14px; border: 1px solid var(--tile-border);
          background: rgba(128,128,128,0.2); color: inherit; font-size: 13px; font-weight: 600;
          cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 5px;
        }
        .rem-key:active { transform: scale(0.95); background: rgba(255,255,255,0.28); }
        .rem-dpad { display: grid; grid-template-columns: repeat(3, 64px); gap: 10px; margin: 4px auto; justify-content: center; }
        .rem-dpad .rem-key { height: 54px; border-radius: 16px; }
        .rem-dpad .rem-key.ok { background: #0a84ff; color: #fff; border-color: transparent; border-radius: 50%; }
        .rem-sliders { display: flex; flex-direction: column; gap: 8px; }
        .rem-sl-card {
          background: rgba(128,128,128,0.14); border-radius: 15px; padding: 9px 12px;
          display: flex; flex-direction: column; gap: 6px;
        }
        .rem-sl-top { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 600; }
        .rem-sl-lbl { display: flex; align-items: center; gap: 6px; min-width: 0; }
        .rem-sl-lbl span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      </style>
    `;
  }
});
Object.assign(AppleHomeGridCard.prototype, {
  /* ===== HAPTIK ===== */
  _haptic(type = 'light') {
    this._fire('haptic', type);
    const pat = type === 'warning' ? [20, 40, 20] : (type === 'success' ? [10, 30, 15] : (type === 'medium' ? 18 : 10));
    try { navigator.vibrate?.(pat); } catch { }
  },

  /* ===== SERVER-SEITIGER USER-LAYOUT-SYNC (PRO-PROFIL + SHARED) ===== */
  async _syncPrefsFromServer() {
    if (!this._hass || this._serverSyncKey === this._storageKey()) return;
    const key = this._storageKey(), shKey = this._sharedKey();
    this._serverSyncKey = key;
    const cfgVer = Number(this._config.layout_version || 1);
    let dirty = false;
    try {
      const [resProf, resShared] = await Promise.all([
        this._hass.callWS({ type: 'frontend/get_user_data', key }).catch(() => null),
        this._hass.callWS({ type: 'frontend/get_user_data', key: shKey }).catch(() => null)
      ]);
      const remote = resProf?.value;
      if (remote && typeof remote === 'object' && Number(remote.layout_version || 0) >= cfgVer) {
        if (Number(remote._updatedAt || 0) > Number(this._prefs._updatedAt || 0)) {
          this._prefs = remote;
          try { localStorage.setItem(key, JSON.stringify(remote)); } catch { }
          dirty = true;
        }
      }
      const rSh = resShared?.value;
      if (rSh && typeof rSh === 'object' && Number(rSh.layout_version || 0) >= cfgVer) {
        let localShTs = 0;
        try { localShTs = Number(JSON.parse(localStorage.getItem(shKey) || '{}')._updatedAt || 0); } catch { }
        if (Number(rSh._updatedAt || 0) > Math.max(localShTs, Number(this._prefs._updatedAt || 0))) {
          for (const k of this._sharedPrefKeys()) if (rSh[k] !== undefined) this._prefs[k] = rSh[k];
          try { localStorage.setItem(shKey, JSON.stringify(rSh)); } catch { }
          dirty = true;
        }
      }
      if (dirty) { this._applyKioskMode(Boolean(this._prefs?.kiosk)); this._render(); }
    } catch { }
  },

  _pushPrefsToServer() {
    if (!this._hass) return;
    this._prefs._updatedAt = this._prefs._updatedAt || Date.now();
    const key = this._storageKey(), shKey = this._sharedKey(), shVal = this._extractSharedPrefs();
    try {
      localStorage.setItem(key, JSON.stringify(this._prefs));
      localStorage.setItem(shKey, JSON.stringify(shVal));
    } catch { }
    clearTimeout(this._syncTimer);
    this._syncTimer = setTimeout(() => {
      this._hass?.callWS({ type: 'frontend/set_user_data', key, value: this._prefs }).catch(() => { });
      this._hass?.callWS({ type: 'frontend/set_user_data', key: shKey, value: shVal }).catch(() => { });
    }, 600);
  },

  /* ===== PIN / BESTÄTIGUNGS-SCHUTZ ===== */
  _guardAction(tile, onAllow) {
    if (!tile) { onAllow(); return; }
    if (tile.pin) { this._openPinModal(tile, onAllow); return; }
    if (tile.confirm) { this._openConfirmModal(tile, onAllow); return; }
    this._haptic('light');
    onAllow();
  },

  _openConfirmModal(tile, onAllow) {
    this.shadowRoot.querySelector('.guard-backdrop')?.remove();
    const m = document.createElement('div');
    m.className = 'modal-backdrop guard-backdrop';
    m.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:320px;text-align:center;">
        <div class="sheet-grabber"></div>
        <div class="modal-title" style="margin-bottom:8px;">${this._esc(tile.name)}</div>
        <div class="sub-lbl" style="margin-bottom:16px;">Are you sure you want to perform this action?</div>
        <div class="btn-row">
          <button class="pill-action" data-cancel="1">Cancel</button>
          <button class="pill-action on" style="background:#ff453a;" data-ok="1">Confirm</button>
        </div>
      </div>`;
    m.addEventListener('click', e => { if (e.target === m) m.remove(); });
    m.querySelector('[data-cancel]')?.addEventListener('click', () => m.remove());
    m.querySelector('[data-ok]')?.addEventListener('click', () => { this._haptic('medium'); m.remove(); onAllow(); });
    this.shadowRoot.appendChild(m);
  },

  _openPinModal(tile, onAllow) {
    this.shadowRoot.querySelector('.guard-backdrop')?.remove();
    const expected = String(tile.pin);
    let entered = '';
    const m = document.createElement('div');
    m.className = 'modal-backdrop guard-backdrop';
    m.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:300px;text-align:center;">
        <div class="sheet-grabber"></div>
        <div class="modal-hdr">
          <div class="modal-title">🔒 ${this._esc(tile.name)}</div>
          <button class="modal-close" data-cancel="1">✕</button>
        </div>
        <div class="pin-dots" id="pin-dots">${Array(expected.length).fill('<span class="pin-dot"></span>').join('')}</div>
        <div class="pin-pad">
          ${['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map(k =>
      k ? `<button class="pin-key" data-k="${k}">${k}</button>` : '<div></div>'
    ).join('')}
        </div>
      </div>`;

    const dotsWrap = m.querySelector('#pin-dots');
    const close = () => { window.removeEventListener('keydown', onKey); m.remove(); };
    const updateDots = (err = false) => {
      dotsWrap.classList.toggle('shake', err);
      m.querySelectorAll('.pin-dot').forEach((d, i) => {
        d.classList.toggle('filled', i < entered.length);
        d.classList.toggle('err', err);
      });
    };
    const press = k => {
      this._haptic('light');
      if (k === '⌫') { entered = entered.slice(0, -1); updateDots(); return; }
      if (entered.length >= expected.length) return;
      entered += k;
      updateDots();
      if (entered.length === expected.length) {
        if (entered === expected) {
          this._haptic('success'); close(); onAllow();
        } else {
          this._haptic('warning'); updateDots(true);
          setTimeout(() => { entered = ''; updateDots(false); }, 450);
        }
      }
    };
    const onKey = e => {
      if (!m.isConnected) { window.removeEventListener('keydown', onKey); return; }
      if (e.key >= '0' && e.key <= '9') { e.preventDefault(); press(e.key); }
      else if (e.key === 'Backspace') { e.preventDefault(); press('⌫'); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', onKey);

    m.querySelectorAll('.pin-key').forEach(b => b.addEventListener('click', () => press(b.dataset.k)));
    m.addEventListener('click', e => { if (e.target === m) close(); });
    m.querySelector('[data-cancel]')?.addEventListener('click', close);
    this.shadowRoot.appendChild(m);
  },

  /* ===== LONG-PRESS iOS CONTEXT-MENÜ (MIT PREVIEW + QUICK CONTROLS) ===== */
  _openContextMenu(tile, x, y, tileEl = null) {
    this.shadowRoot.querySelector('.ctx-backdrop')?.remove();
    this.shadowRoot.querySelectorAll('.tile.ctx-popped').forEach(t => t.classList.remove('ctx-popped'));
    this._haptic('medium');
    if (tileEl) tileEl.classList.add('ctx-popped');

    const bg = document.createElement('div');
    bg.className = 'ctx-backdrop';
    const close = () => { tileEl?.classList.remove('ctx-popped'); bg.remove(); };

    const st = tile.entity ? this._hass?.states[tile.entity] : null;
    const dom = tile.entity ? tile.entity.split('.')[0] : '';
    const isLight = dom === 'light' && st;
    const canToggle = Array.isArray(tile.entities)
      ? tile.entities.some(e => this._isControllableDomain?.(e.split('.')[0]))
      : Boolean(dom && (this._isControllableDomain?.(dom) || ['vacuum', 'lawn_mower'].includes(dom)));
    const canSchedule = Boolean(tile.scheduler_entity || (dom && ['light', 'climate', 'switch', 'input_boolean', 'fan', 'cover', 'media_player', 'vacuum', 'number', 'input_number'].includes(dom)));
    const curBri = isLight && st.state === 'on' ? Math.round(((st.attributes?.brightness ?? 255) / 255) * 100) : 0;
    const menuW = 220;
    const rect = tileEl?.getBoundingClientRect();
    const left = Math.max(12, Math.min(window.innerWidth - menuW - 12, rect ? rect.left : x - menuW / 2));

    bg.innerHTML = `
      <div class="ctx-menu theme-${this._prefs.theme}" style="left:${left}px;top:12px;width:${menuW}px;">
        ${tileEl ? '' : `<div class="ctx-title">${this._esc(tile.name)}</div>`}
        ${isLight ? `
          <div class="ctx-quick">
            <div class="ctx-quick-lbl"><span>Brightness</span><span data-ctx-bri-lbl="1">${curBri > 0 ? curBri + '%' : 'Off'}</span></div>
            <input type="range" min="0" max="100" value="${curBri}" class="apple-slider" data-ctx-bri="${this._esc(tile.entity)}">
          </div>` : ''}
        ${canToggle ? `<button class="ctx-item" data-ctx="toggle">⚡ Toggle</button>` : ''}
        <button class="ctx-item" data-ctx="popup">🎛️ Controls / Details</button>
        ${canSchedule ? `<button class="ctx-item" data-ctx="scheduler">📅 Curve Scheduler</button>` : ''}
        ${tile.entity ? `<button class="ctx-item" data-ctx="notify">🔔 Notification</button>` : ''}
        ${tile.entity ? `<button class="ctx-item" data-ctx="more-info">ℹ️ HA Info</button>` : ''}
        <button class="ctx-item" data-ctx="edit">✎ Edit tile</button>
      </div>`;

    const briSl = bg.querySelector('[data-ctx-bri]');
    if (briSl) {
      briSl.addEventListener('input', () => {
        const lbl = bg.querySelector('[data-ctx-bri-lbl]');
        if (lbl) lbl.textContent = Number(briSl.value) > 0 ? `${briSl.value}%` : 'Off';
      });
      briSl.addEventListener('change', () => {
        const v = Number(briSl.value);
        v <= 0 ? this._call('light', 'turn_off', { entity_id: briSl.dataset.ctxBri }) : this._call('light', 'turn_on', { entity_id: briSl.dataset.ctxBri, brightness_pct: v });
      });
    }

    bg.addEventListener('click', e => { if (e.target === bg) close(); });
    bg.querySelectorAll('[data-ctx]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.ctx; close();
      if (act === 'toggle') this._guardAction(tile, () => this._toggleTile(tile));
      else if (act === 'popup') { this._activeModalTile = tile; this._modalTab = 'control'; this._renderModal(); }
      else if (act === 'scheduler') { this._activeModalTile = tile; this._modalTab = 'scheduler'; this._renderModal(); }
      else if (act === 'notify') this._openNotifyModal(tile.entity);
      else if (act === 'more-info') this._fire('hass-more-info', { entityId: tile.entity });
      else if (act === 'edit') this._openTileEditor(tile);
    }));
    this.shadowRoot.appendChild(bg);
    const menuEl = bg.querySelector('.ctx-menu');
    if (menuEl) {
      const mh = menuEl.offsetHeight || 220;
      let top;
      if (rect) {
        const spaceBelow = window.innerHeight - rect.bottom - 14;
        const spaceAbove = rect.top - 14;
        top = spaceBelow >= mh || spaceBelow >= spaceAbove
          ? Math.min(window.innerHeight - mh - 12, rect.bottom + 10)
          : Math.max(12, rect.top - mh - 10);
      } else {
        top = Math.max(12, Math.min(window.innerHeight - mh - 12, y));
      }
      menuEl.style.top = `${top}px`;
    }
  },

  /* ===== TO-DO / EINKAUFSLISTE WIDGET ===== */
  async _mountTodoWidget(container, tile, force = false) {
    if (!container || !tile?.entity || !this._hass) return;
    if (!container.dataset.clickBound) {
      container.dataset.clickBound = '1';
      container.addEventListener('click', e => e.stopPropagation());
    }
    const now = Date.now();
    if (!force && container.dataset.todoTs && (now - Number(container.dataset.todoTs)) < 15000) return;
    container.dataset.todoTs = String(now);

    let items = [];
    try {
      const res = await this._hass.callWS({
        type: 'call_service',
        domain: 'todo',
        service: 'get_items',
        service_data: { status: ['needs_action'] },
        target: { entity_id: tile.entity },
        return_response: true
      });
      items = res?.response?.[tile.entity]?.items || [];
    } catch {
      container.innerHTML = '<div class="sub-lbl">Could not load list</div>';
      return;
    }
    if (!container.isConnected) return;

    container.innerHTML = `
      <div class="todo-add-row">
        <input class="todo-in" placeholder="+ Add item…">
        <button class="q-btn" data-todo-add="1">+</button>
      </div>
      <div class="todo-items">
        ${items.length ? items.slice(0, 12).map(it => `
          <div class="todo-row" data-todo-uid="${this._esc(it.uid || it.summary)}">
            <span class="todo-chk"></span>
            <span class="todo-txt">${this._esc(it.summary)}</span>
          </div>`).join('') : '<div class="sub-lbl" style="padding:6px;">All done ✓</div>'}
      </div>`;

    const inp = container.querySelector('.todo-in');
    const addFn = async () => {
      const val = (inp?.value || '').trim();
      if (!val) return;
      inp.value = '';
      this._haptic('light');
      await this._hass.callService('todo', 'add_item', { entity_id: tile.entity, item: val });
      this._mountTodoWidget(container, tile, true);
    };
    container.querySelector('[data-todo-add]')?.addEventListener('click', addFn);
    inp?.addEventListener('keydown', e => { if (e.key === 'Enter') addFn(); });

    container.querySelectorAll('[data-todo-uid]').forEach(row => row.addEventListener('click', async () => {
      this._haptic('light');
      row.style.opacity = '0.35';
      await this._hass.callService('todo', 'update_item', {
        entity_id: tile.entity,
        item: row.dataset.todoUid,
        status: 'completed'
      });
      this._mountTodoWidget(container, tile, true);
    }));
  },

  /* ===== RAUM-KOPFZEILEN-STATUS (Temp, Feuchte, Licht, Sicherheit, Medien) ===== */
  _getGroupStatus(tileIds) {
    const map = this._tileMap();
    const temps = [], hums = [], onLightEntities = [];
    let openSec = 0, activeMedia = 0;
    const hideScope = this._activeCat ? null : this._activeTab;
    for (const id of tileIds) {
      const t = map[id];
      if (!t) continue;
      if (this._activeCat ? this._isCatTileHidden(t) : this._isTileHidden(id, hideScope)) continue;
      const st = t.entity ? this._hass?.states[t.entity] : null;
      const dom = t.entity ? t.entity.split('.')[0] : '';
      const dc = st?.attributes?.device_class || '';
      if (dom === 'climate') {
        const cur = Number(st?.attributes?.current_temperature);
        if (!Number.isNaN(cur)) temps.push(cur);
        const h = Number(st?.attributes?.current_humidity);
        if (!Number.isNaN(h)) hums.push(h);
      } else if (dom === 'sensor') {
        const v = Number(st?.state);
        if (!Number.isNaN(v)) {
          if (dc === 'temperature') temps.push(v);
          else if (dc === 'humidity') hums.push(v);
        }
      } else if (dom === 'cover' && st?.state === 'open') openSec++;
      else if (dom === 'lock' && st?.state === 'unlocked') openSec++;
      else if (dom === 'binary_sensor' && ['door', 'window', 'garage_door', 'opening'].includes(dc) && st?.state === 'on') openSec++;
      else if (dom === 'media_player' && st?.state === 'playing') activeMedia++;

      if (this._tileCategory(t) === 'lights') {
        const list = Array.isArray(t.entities) ? t.entities : (t.entity ? [t.entity] : []);
        list.forEach(eid => { if (this._hass?.states[eid]?.state === 'on') onLightEntities.push(eid); });
      }
    }
    const avgTemp = temps.length ? (temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1) + ' °C' : null;
    const avgHum = hums.length ? Math.round(hums.reduce((a, b) => a + b, 0) / hums.length) + '%' : null;
    return { avgTemp, avgHum, lightsOn: onLightEntities.length, onLightEntities, openSec, activeMedia };
  },

  _renderGroupStatusInner(tileIds, roomName = '') {
    const st = this._getGroupStatus(tileIds);
    const vac = this._findVacuumForRoom(roomName);
    if (!st.avgTemp && !st.avgHum && !st.lightsOn && !st.openSec && !st.activeMedia && !vac) return '';
    const parts = [];
    if (st.avgTemp) parts.push(`🌡 ${st.avgTemp}`);
    if (st.avgHum) parts.push(`💧 ${st.avgHum}`);
    if (st.lightsOn) parts.push(`💡 ${this._t('{value} on', { value: st.lightsOn })}`);
    if (st.openSec) parts.push(`🔓 ${this._t('{value} open', { value: st.openSec })}`);
    if (st.activeMedia) parts.push(`🎵 ${st.activeMedia}`);
    const idsAttr = this._esc(st.onLightEntities.join(','));
    const vacButton = vac?.areaId
      ? `<button class="room-vac-btn" data-room-area="${this._esc(vac.entity)}|${this._esc(vac.areaId)}" title="${this._esc(this._t('Vacuum {room}', { room: vac.areaName }))}"><ha-icon icon="mdi:robot-vacuum" style="--mdc-icon-size:13px;"></ha-icon> Vacuum</button>`
      : (vac ? `<button class="room-vac-btn" data-room-vac="${this._esc(vac.entity)}|${this._esc(vac.room.id)}" title="${this._esc(this._t('Vacuum {room}', { room: vac.room.name }))}"><ha-icon icon="mdi:robot-vacuum" style="--mdc-icon-size:13px;"></ha-icon> Vacuum</button>` : '');
    return `
      <div class="room-status">
        ${parts.length ? `<span>${parts.join(' · ')}</span>` : ''}
        ${st.lightsOn ? `<button class="room-off-btn" data-room-off="${idsAttr}">Off</button>` : ''}
        ${vacButton}
      </div>`;
  },

  _renderGroupStatusHtml(tileIds, roomName = '') {
    return `<span data-group-status="1" data-gs-ids="${this._esc(tileIds.join(','))}" data-gs-room="${this._esc(roomName)}">${this._renderGroupStatusInner(tileIds, roomName)}</span>`;
  },

  _findSchedulerSwitch(entityId) {
    if (!this._hass || !entityId) return null;
    const exact = this._hass.states[`switch.scheduler_${entityId.replace(/\./g, '_')}`];
    if (exact) return exact;
    return Object.values(this._hass.states).find(s =>
      (s.entity_id.startsWith('switch.scheduler_') || s.entity_id.startsWith('switch.universal_scheduler_')) &&
      s.attributes?.target_entity === entityId
    ) || null;
  },

  _hasUserNotification(entityId) {
    if (!this._hass || !entityId) return false;
    const autoRules = this._getNotificationAutomations(false);
    const hitAuto = autoRules.some(a => {
      if (a.state !== 'on') return false;
      const desc = String(a.attributes?.description || '');
      return desc.endsWith(`:${entityId}`) || desc.includes(`:${entityId} `) || desc === entityId;
    });
    if (hitAuto) return true;
    return this._getProxyNotifyRules(false).some(r => r.e === entityId);
  },

  _fetchRelatedAutomations(entityId) {
    if (!this._hass || !entityId) return;
    if (!this._autoRelCache) this._autoRelCache = {};
    if (this._autoRelCache[entityId]) return;
    this._autoRelCache[entityId] = { loading: true, list: [] };
    if (!this._autoRelQueue) this._autoRelQueue = [];
    this._autoRelQueue.push(entityId);
    this._drainRelatedQueue();
  },

  _drainRelatedQueue() {
    if (!this._hass || !this._autoRelQueue?.length) return;
    this._autoRelInFlight = this._autoRelInFlight || 0;
    while (this._autoRelInFlight < 2 && this._autoRelQueue.length) {
      const entityId = this._autoRelQueue.shift();
      this._autoRelInFlight++;
      this._hass.callWS({ type: 'search/related', item_type: 'entity', item_id: entityId })
        .then(res => {
          const list = (res?.automation || []).filter(aid => {
            const st = this._hass?.states[aid];
            const fn = st?.attributes?.friendly_name || '';
            return !aid.includes('ahgc_notify') && !fn.startsWith('🔔') && !fn.startsWith('🚨');
          });
          this._autoRelCache[entityId] = { loading: false, list };
          clearTimeout(this._autoRelRenderTimer);
          this._autoRelRenderTimer = setTimeout(() => this._updateStates(), 80);
        })
        .catch(() => { this._autoRelCache[entityId] = { loading: false, list: [] }; })
        .finally(() => {
          this._autoRelInFlight--;
          setTimeout(() => this._drainRelatedQueue(), 60);
        });
    }
  },

  _hasActiveAutomation(entityId) {
    if (!this._hass || !entityId) return false;
    if (!this._autoRelCache?.[entityId]) return false;
    return this._autoRelCache[entityId].list.some(aid => this._hass.states[aid]?.state === 'on');
  },

  _getTileBadgesHtml(tile) {
    if (this._editMode) return '';
    const ent = tile.scheduler_entity || tile.entity;
    const schedSw = ent ? this._findSchedulerSwitch(ent) : null;
    const hasSched = Boolean(schedSw && schedSw.state === 'on');
    const hasNotif = Boolean(tile.entity && this._hasUserNotification(tile.entity));
    const hasAuto = Boolean(tile.entity && this._hasActiveAutomation(tile.entity));
    if (!hasSched && !hasNotif && !hasAuto) return '';
    return `
      ${hasAuto ? `<span class="t-badge auto" title="Automation active"><ha-icon icon="mdi:lightning-bolt" style="--mdc-icon-size:12px;"></ha-icon></span>` : ''}
      ${hasSched ? `<span class="t-badge sched" title="Schedule active"><ha-icon icon="mdi:clock-outline" style="--mdc-icon-size:12px;"></ha-icon></span>` : ''}
      ${hasNotif ? `<span class="t-badge notif" title="Notification active"><ha-icon icon="mdi:bell" style="--mdc-icon-size:12px;"></ha-icon></span>` : ''}
    `;
  },

  _scheduleKioskApply(delay = 150) {
    clearTimeout(this._kioskTimer);
    this._kioskTimer = setTimeout(() => {
      if (this.isConnected) this._applyKioskMode(Boolean(this._prefs?.kiosk));
    }, delay);
  },

  _applyKioskMode(enable, retries = 25) {
    clearTimeout(this._kioskTimer);
    const want = Boolean(enable);
    const ha = document.querySelector('home-assistant');
    const main = ha?.shadowRoot?.querySelector('home-assistant-main');
    const lovelace = main?.shadowRoot?.querySelector('ha-panel-lovelace');
    const huiRoot = lovelace?.shadowRoot?.querySelector('hui-root');

    const setStyle = (root, id, css) => {
      if (!root) return false;
      let el = root.getElementById(id);
      if (!want) { el?.remove(); return true; }
      if (!el) { el = document.createElement('style'); el.id = id; root.appendChild(el); }
      el.textContent = css;
      return true;
    };

    const okHdr = setStyle(huiRoot?.shadowRoot, 'ahgc-kiosk-hdr', `
      .header { display: none !important; }
      #view {
        min-height: 100dvh !important;
        padding-top: env(safe-area-inset-top, 0px) !important;
        padding-bottom: env(safe-area-inset-bottom, 0px) !important;
        margin-top: 0 !important;
      }
    `);

    const okSb = setStyle(main?.shadowRoot, 'ahgc-kiosk-sb', `
      :host { --mdc-drawer-width: 0px !important; }
      ha-sidebar { display: none !important; }
    `);

    if (!want) {
      window.dispatchEvent(new Event('resize'));
      return;
    }

    if ((!okHdr || !okSb) && retries > 0) {
      this._kioskTimer = setTimeout(() => {
        if (this.isConnected && this._prefs?.kiosk) this._applyKioskMode(true, retries - 1);
      }, 200);
    }
  },

  _toggleKioskMode() {
    this._prefs.kiosk = !this._prefs.kiosk;
    this._savePrefs();
    this._applyKioskMode(this._prefs.kiosk);
    this._render();
  },

  _getTileAutomations(tile) {
    if (!tile || !this._hass) return [];
    const manual = Array.isArray(tile.automations) ? tile.automations : (tile.automation ? [tile.automation] : []);
    const ents = [tile.entity, tile.secondary_entity, ...(Array.isArray(tile.entities) ? tile.entities : [])].filter(Boolean);
    const rel = [];
    for (const eid of ents) {
      if (!this._autoRelCache?.[eid]) this._fetchRelatedAutomations(eid);
      else rel.push(...(this._autoRelCache[eid].list || []));
    }
    return [...new Set([...manual, ...rel])];
  },
});