Object.assign(AppleHomeGridCard.prototype, {
  _resolveSectionPositions(tabId, itemIds, tileMap, cols) {
    const tabPos = this._prefs.positions?.[tabId] || {};
    const occupied = new Set();
    const result = {};

    const isFree = (col, row, w, h) => {
      if (col < 1 || row < 1 || col + w - 1 > cols) return false;
      for (let r = row; r < row + h; r++) {
        for (let c = col; c < col + w; c++) {
          if (occupied.has(`${c},${r}`)) return false;
        }
      }
      return true;
    };

    const occupy = (col, row, w, h) => {
      for (let r = row; r < row + h; r++) {
        for (let c = col; c < col + w; c++) occupied.add(`${c},${r}`);
      }
    };

    const findFirstFree = (w, h, startRow = 1) => {
      for (let r = startRow; r < 200; r++) {
        for (let c = 1; c <= cols - w + 1; c++) {
          if (isFree(c, r, w, h)) return { col: c, row: r };
        }
      }
      return { col: 1, row: startRow };
    };

    // 1. Zuerst Kacheln mit gespeicherter Position platzieren
    const unplaced = [];
    for (const id of itemIds) {
      const tile = tileMap[id];
      if (!tile) continue;
      const sz = this._getTileSize(tile);
      const w = Math.min(sz.c, cols), h = sz.r;
      const saved = tabPos[id];
      if (saved && saved.col >= 1 && saved.row >= 1) {
        const clampedCol = Math.min(saved.col, Math.max(1, cols - w + 1));
        if (isFree(clampedCol, saved.row, w, h)) {
          result[id] = { col: clampedCol, row: saved.row, w, h };
          occupy(clampedCol, saved.row, w, h);
        } else {
          unplaced.push({ id, w, h, prefRow: saved.row });
        }
      } else {
        unplaced.push({ id, w, h, prefRow: 1 });
      }
    }

    // 2. Restliche Kacheln in erste freie Zellen packen
    for (const u of unplaced) {
      const spot = findFirstFree(u.w, u.h, u.prefRow);
      result[u.id] = { col: spot.col, row: spot.row, w: u.w, h: u.h };
      occupy(spot.col, spot.row, u.w, u.h);
    }

    return result;
  },

  _commitSectionMembership() {
    const flat = [];
    this.shadowRoot.querySelectorAll('.section-block').forEach(sec => {
      const divId = sec.dataset.dividerId;
      if (divId) flat.push(divId);
      sec.querySelectorAll('.section-grid > .tile, .section-grid > .drop-placeholder').forEach(el => {
        const id = el.dataset.itemId || el.dataset.placeholderFor;
        if (id && !el.classList.contains('dragging-hidden')) {
          flat.push(...(this._generatedRoomGroups?.[id] || [id]));
        }
      });
    });
    this._prefs.tabItems[this._activeTab] = [...new Set(flat)];
  },

  _moveTab(tabId, dir) {
    const idx = this._prefs.tabs.findIndex(t => t.id === tabId);
    const target = idx + dir;
    if (idx < 1 || target < 1 || target >= this._prefs.tabs.length) return;
    [this._prefs.tabs[idx], this._prefs.tabs[target]] = [this._prefs.tabs[target], this._prefs.tabs[idx]];
    this._savePrefs();
    this._render();
  },

  _reorderTabs(srcId, targetId) {
    if (!srcId || !targetId || srcId === targetId || srcId === 'all' || targetId === 'all') return;
    const tabs = [...this._prefs.tabs];
    const from = tabs.findIndex(t => t.id === srcId), to = tabs.findIndex(t => t.id === targetId);
    if (from < 1 || to < 1) return;
    const [item] = tabs.splice(from, 1);
    tabs.splice(to, 0, item);
    this._prefs.tabs = tabs;
    this._savePrefs();
    this._render();
  },

  _bindEditInteractions(tileMap) {
    const root = this.shadowRoot;
    const maxCols = this._getGridCols();

    // Tab-Reihenfolge: ◀/▶ Buttons + Drag & Drop
    root.querySelectorAll('[data-move-tab]').forEach(btn => btn.addEventListener('click', ev => {
      ev.stopPropagation();
      this._moveTab(btn.dataset.moveTab, Number(btn.dataset.dir));
    }));
    let dragTabId = null;
    root.querySelectorAll('.tab-btn[data-tab-draggable="1"]').forEach(btn => {
      btn.addEventListener('dragstart', () => { dragTabId = btn.dataset.tab; });
      btn.addEventListener('dragover', ev => { ev.preventDefault(); btn.classList.add('tab-drag-over'); });
      btn.addEventListener('dragleave', () => btn.classList.remove('tab-drag-over'));
      btn.addEventListener('drop', ev => {
        ev.preventDefault(); btn.classList.remove('tab-drag-over');
        this._reorderTabs(dragTabId, btn.dataset.tab);
      });
    });
    // Helpers already on prototype: _pushUndo / _undoLastEdit / _autoPackGrid
    // Resize Handle (behält col/row bei)
    root.querySelectorAll('[data-resize-id]').forEach(handle => {
      handle.addEventListener('pointerdown', ev => {
        ev.stopPropagation(); ev.preventDefault();
        const id = handle.dataset.resizeId, el = handle.closest('.tile'), tile = tileMap[id];
        if (!el || !tile) return;
        handle.setPointerCapture(ev.pointerId);
        const cur = this._getTileSize(tile), startX = ev.clientX, startY = ev.clientY;
        const curCol = Number(el.dataset.col || 1), curRow = Number(el.dataset.row || 1);
        const cellW = (el.offsetWidth / Math.max(1, cur.c)) + 10, cellH = (el.offsetHeight / Math.max(1, cur.r)) + 10;
        let nextC = cur.c, nextR = cur.r;
        const badge = el.querySelector('.size-badge');
        const maxRows = Number(this._config.max_tile_rows || 12);
        const onMove = e => {
          nextC = Math.max(1, Math.min(maxCols - curCol + 1, cur.c + Math.round((e.clientX - startX) / cellW)));
          nextR = Math.max(1, Math.min(maxRows, cur.r + Math.round((e.clientY - startY) / cellH)));
          el.style.gridColumn = `${curCol} / span ${nextC}`;
          el.style.gridRow = `${curRow} / span ${nextR}`;
          if (badge) badge.textContent = `${nextC}×${nextR}`;
        };
        const onUp = () => {
          handle.removeEventListener('pointermove', onMove); handle.removeEventListener('pointerup', onUp);
          this._pushUndo('Size changed');
          this._prefs.sizes[id] = { c: nextC, r: nextR };
          if (!this._prefs.positions[this._activeTab]) this._prefs.positions[this._activeTab] = {};
          this._prefs.positions[this._activeTab][id] = { col: curCol, row: curRow };
          this._savePrefs(); this._render();
        };
        handle.addEventListener('pointermove', onMove); handle.addEventListener('pointerup', onUp);
      });
    });

    // Echtes 2D-Grid Drag & Drop
    root.querySelectorAll('.tile').forEach(el => {
      el.addEventListener('pointerdown', ev => {
        if (ev.target.closest('button, input, select, .resize-handle')) return;
        const srcId = el.dataset.itemId, tile = tileMap[srcId];
        if (!tile) return;
        ev.stopPropagation();
        try { el.setPointerCapture(ev.pointerId); } catch { }
        const sz = this._getTileSize(tile);
        const w = Math.min(sz.c, maxCols), h = sz.r;
        const startX = ev.clientX, startY = ev.clientY;
        const rect = el.getBoundingClientRect(), offX = startX - rect.left, offY = startY - rect.top;
        const rowH = this._profile === 'mobile' ? 70 : 74;
        const gap = this._profile === 'mobile' ? 9 : 10;

        let active = false, ghost = null, placeholder = null;
        const origCol = Number(el.dataset.col || 1), origRow = Number(el.dataset.row || 1);
        const origGrid = el.closest('.section-grid');
        let targetCol = origCol, targetRow = origRow;
        let targetGrid = origGrid;

        const blockTouch = e => { if (e.cancelable) e.preventDefault(); };

        const calcCell = (grid, ghostLeft, ghostTop) => {
          const gr = grid.getBoundingClientRect();
          const colW = (gr.width - gap * (maxCols - 1)) / maxCols;
          const col = Math.max(1, Math.min(maxCols - w + 1, Math.round((ghostLeft - gr.left) / (colW + gap)) + 1));
          const row = Math.max(1, Math.round((ghostTop - gr.top) / (rowH + gap)) + 1);
          return { col, row };
        };

        const onMove = e => {
          if (!active && Math.hypot(e.clientX - startX, e.clientY - startY) < 7) return;
          if (!active) {
            active = true;
            ghost = el.cloneNode(true);
            ghost.classList.add('drag-ghost');
            ghost.style.width = rect.width + 'px';
            ghost.style.height = rect.height + 'px';
            root.appendChild(ghost);

            placeholder = document.createElement('div');
            placeholder.className = 'drop-placeholder';
            placeholder.dataset.placeholderFor = srcId;
            placeholder.style.gridColumn = `${targetCol} / span ${w}`;
            placeholder.style.gridRow = `${targetRow} / span ${h}`;
            targetGrid.appendChild(placeholder);
            el.classList.add('dragging-hidden');
          }

          const gLeft = e.clientX - offX;
          const gTop = e.clientY - offY;
          ghost.style.left = gLeft + 'px';
          ghost.style.top = gTop + 'px';

          const hit = root.elementFromPoint(e.clientX, e.clientY);
          root.querySelectorAll('.tab-btn.tab-drag-over').forEach(b => b.classList.remove('tab-drag-over'));
          const hitTab = hit?.closest('.tab-btn[data-tab]');
          if (hitTab && hitTab.dataset.tab !== this._activeTab) {
            hitTab.classList.add('tab-drag-over');
            el.dataset.dropTab = hitTab.dataset.tab;
          } else {
            delete el.dataset.dropTab;
            const hitGrid = hit?.closest('.section-grid') || targetGrid;
            if (hitGrid) {
              targetGrid = hitGrid;
              if (!targetGrid.contains(placeholder)) targetGrid.appendChild(placeholder);
              const pos = calcCell(targetGrid, gLeft, gTop);
              targetCol = pos.col;
              targetRow = pos.row;
              placeholder.style.gridColumn = `${targetCol} / span ${w}`;
              placeholder.style.gridRow = `${targetRow} / span ${h}`;
            }
          }
        };

        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          window.removeEventListener('touchmove', blockTouch);
          root.querySelectorAll('.tab-btn.tab-drag-over').forEach(b => b.classList.remove('tab-drag-over'));
          ghost?.remove();
          placeholder?.remove();
          el.classList.remove('dragging-hidden');
        };

        const onCancel = () => cleanup();

        const onUp = () => {
          const wasActive = active;
          const dropTab = el.dataset.dropTab;
          delete el.dataset.dropTab;
          if (wasActive && dropTab) {
            this._pushUndo('Tab assigned');
            const moveIds = this._generatedRoomGroups?.[srcId] || [srcId];
            if (!Array.isArray(this._prefs.tabItems[dropTab])) this._prefs.tabItems[dropTab] = [];
            for (const mid of moveIds) {
              if (!this._prefs.tabItems[dropTab].includes(mid)) this._prefs.tabItems[dropTab].push(mid);
            }
            if (this._activeTab !== 'all' && dropTab !== 'all') {
              const mvSet = new Set(moveIds);
              this._prefs.tabItems[this._activeTab] = (this._prefs.tabItems[this._activeTab] || []).filter(x => !mvSet.has(x));
            }
            this._savePrefs();
            cleanup();
            this._render();
            this._toast('Tile moved to tab', false, () => this._undoLastEdit());
            return;
          }
          if (wasActive) {
            this._pushUndo('Moved');
            if (!this._prefs.positions) this._prefs.positions = {};
            if (!this._prefs.positions[this._activeTab]) this._prefs.positions[this._activeTab] = {};

            const overlaps = [];
            targetGrid.querySelectorAll('.tile:not(.dragging-hidden)').forEach(tEl => {
              const tid = tEl.dataset.itemId;
              if (!tid) return;
              const tc = Number(tEl.dataset.col || 1), tr = Number(tEl.dataset.row || 1);
              if (!this._prefs.positions[this._activeTab][tid]) {
                this._prefs.positions[this._activeTab][tid] = { col: tc, row: tr };
              }
              const tTile = tileMap[tid];
              const tSz = tTile ? this._getTileSize(tTile) : { c: 1, r: 1 };
              const tw = Math.min(tSz.c, maxCols), th = tSz.r;
              if (targetCol < tc + tw && targetCol + w > tc && targetRow < tr + th && targetRow + h > tr) {
                overlaps.push(tid);
              }
            });

            const m = tile._autoGroup ? srcId.match(/^(room_group_lights_.+)_(\d+)_(\d+)$/) : null;
            const targetSecIdx = targetGrid?.dataset?.sectionGrid;
            const posKey = (m && targetSecIdx !== undefined && m[2] !== targetSecIdx) ? `${m[1]}_${targetSecIdx}_0` : srcId;
            if (posKey !== srcId) {
              if (this._prefs.sizes?.[srcId]) {
                this._prefs.sizes[posKey] = this._prefs.sizes[srcId];
                delete this._prefs.sizes[srcId];
              }
              delete this._prefs.positions[this._activeTab][srcId];
            }
            if (targetGrid === origGrid && overlaps.length === 1) {
              this._prefs.positions[this._activeTab][overlaps[0]] = { col: origCol, row: origRow };
            }
            this._prefs.positions[this._activeTab][posKey] = { col: targetCol, row: targetRow };
            this._commitSectionMembership();
            const curList = this._prefs.tabItems[this._activeTab] || [];
            const srcIds = this._generatedRoomGroups?.[srcId] || [srcId];
            if (overlaps.length) {
              const firstOvId = (this._generatedRoomGroups?.[overlaps[0]] || [overlaps[0]])[0];
              const srcIdx = curList.indexOf(srcIds[0]);
              const ovIdx = curList.indexOf(firstOvId);
              if (srcIdx > ovIdx && ovIdx >= 0) {
                const without = curList.filter(x => !srcIds.includes(x));
                without.splice(ovIdx, 0, ...srcIds);
                this._prefs.tabItems[this._activeTab] = without;
              }
            }
            this._savePrefs();
          }
          cleanup();
          if (wasActive) this._render();
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        window.addEventListener('touchmove', blockTouch, { passive: false });
      });
    });
  },

  async _saveAsDefault() {
    if (!this._hass?.user?.is_admin) return;
    const mergedTiles = this._allTiles();
    const nextVer = Number(this._config.layout_version || 1) + 1;
    const defaultLayouts = JSON.parse(JSON.stringify(this._config.default_layouts || {}));
    for (const prof of ['desktop', 'tablet', 'mobile']) {
      const key = `ahgc_v7_${this._config.storage_id || 'home'}_${this._userId}_${prof}`;
      let p = prof === this._profile ? this._prefs : null;
      if (!p) { try { p = JSON.parse(localStorage.getItem(key) || 'null'); } catch { } }
      if (p) defaultLayouts[prof] = { theme: p.theme, kiosk: p.kiosk, tabs: p.tabs, dividers: p.dividers, sizes: p.sizes, positions: p.positions, hidden: p.hidden, hiddenByTab: p.hiddenByTab, tabItems: p.tabItems, tabBg: p.tabBg, sceneColors: p.sceneColors };
    }
    const updatedCardCfg = { ...this._config, layout_version: nextVer, default_theme: this._prefs.theme, tabs: this._prefs.tabs.filter(t => t.id !== 'all'), tiles: mergedTiles, default_layouts: defaultLayouts };
    const seg = window.location.pathname.replace(/^\/+/, '').split('/')[0];
    const url_path = (!seg || seg === 'lovelace') ? null : seg;
    try {
      const dashCfg = await this._hass.callWS({ type: 'lovelace/config', url_path });
      const targetSid = this._config.storage_id || 'home';
      let replaced = false;
      const walk = node => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (let i = 0; i < node.length; i++) {
            const c = node[i];
            if (c && c.type === 'custom:apple-home-grid-card' && (c.storage_id || 'home') === targetSid) { node[i] = updatedCardCfg; replaced = true; }
            else walk(c);
          }
        } else { for (const k of Object.keys(node)) walk(node[k]); }
      };
      walk(dashCfg);
      if (!replaced) throw new Error('Card not found');
      await this._hass.callWS({ type: 'lovelace/config/save', url_path, config: dashCfg });
      this._config = updatedCardCfg; this._prefs.layout_version = nextVer; this._prefs.customTiles = {}; this._savePrefs();
      this._toast(this._t('Default layout v{version} saved!', { version: nextVer }));
    } catch (err) {
      this._openExportImportModal(updatedCardCfg, this._t('Direct save failed ({error})', { error: err?.message || this._t('YAML mode') }));
    }
  },

  _pushUndo(label = '') {
    if (!this._undoStack) this._undoStack = [];
    this._undoStack.push({ label, snap: JSON.stringify(this._prefs) });
    if (this._undoStack.length > 15) this._undoStack.shift();
  },

  _undoLastEdit() {
    const entry = this._undoStack?.pop();
    if (!entry) { this._toast('Nothing to undo'); return; }
    this._prefs = JSON.parse(entry.snap);
    this._savePrefs();
    this._render();
    this._toast(this._t('Undo: {value}', { value: entry.label || this._t('Last action') }));
  },

  _autoPackGrid() {
    this._pushUndo('Auto-Pack');
    if (this._prefs.positions) delete this._prefs.positions[this._activeTab];
    this._savePrefs();
    this._render();
    this._toast('Grid arranged compactly', false, () => this._undoLastEdit());
  },
});
Object.assign(AppleHomeGridCard.prototype, {
  _applySearchFilter() {
    const q = this._searchQuery, root = this.shadowRoot;
    const wrap = root.querySelector('.wrap');
    wrap?.classList.toggle('is-searching', Boolean(q));

    let resWrap = root.querySelector('[data-role="search-results"]');
    if (!resWrap && wrap) {
      resWrap = document.createElement('div');
      resWrap.className = 'sections-wrap';
      resWrap.dataset.role = 'search-results';
      resWrap.style.cssText = 'margin-bottom:14px;display:none;';
      const alerts = root.querySelector('[data-role="alerts"]');
      if (alerts) alerts.insertAdjacentElement('afterend', resWrap);
      else wrap.appendChild(resWrap);
    }

    root.querySelectorAll('.tile:not([data-search-result="1"]), .auto-row, .scene-pill, .cam-card').forEach(el => {
      el.classList.toggle('search-hidden', Boolean(q && !(el.dataset.search || '').toLowerCase().includes(q)));
    });
    root.querySelectorAll('.section-block:not([data-search-block="1"])').forEach(sec => {
      if (!q) { sec.classList.remove('search-hidden'); return; }
      sec.classList.toggle('search-hidden', sec.querySelectorAll('.tile:not(.search-hidden)').length === 0);
    });

    if (!resWrap) return;
    if (!q || !this._hass) {
      resWrap.style.display = 'none';
      resWrap.innerHTML = '';
      return;
    }

    const tileMap = this._tileMap();
    const visibleEnts = new Set();
    root.querySelectorAll('.tile:not([data-search-result="1"]):not(.search-hidden)').forEach(el => {
      const t = tileMap[el.dataset.itemId];
      if (t?.entity) visibleEnts.add(t.entity);
    });

    const reg = this._hass.entities || {};
    const areas = this._hass.areas || {};
    const prio = new Set(['light', 'switch', 'climate', 'cover', 'lock', 'media_player', 'fan', 'vacuum', 'scene', 'script', 'input_boolean']);
    const matches = [];

    for (const [eid, st] of Object.entries(this._hass.states)) {
      if (visibleEnts.has(eid)) continue;
      const re = reg[eid];
      if (re?.disabled_by) continue;
      const fn = st.attributes?.friendly_name || eid.split('.')[1];
      const aid = this._getEntityAreaId(eid);
      const areaName = aid && areas[aid]?.name ? areas[aid].name : '';
      const hay = `${fn} ${eid} ${areaName}`.toLowerCase();
      if (!hay.includes(q)) continue;
      const dom = eid.split('.')[0];
      const score = (fn.toLowerCase().startsWith(q) ? 4 : 0) + (prio.has(dom) ? 2 : 0) + (areaName ? 1 : 0);
      matches.push({ eid, fn, areaName, score });
    }

    matches.sort((a, b) => b.score - a.score || a.fn.localeCompare(b.fn));
    const top = matches.slice(0, 36);

    if (!top.length) {
      resWrap.style.display = 'none';
      resWrap.innerHTML = '';
      return;
    }

    if (!this._liveDeviceTileMap) this._liveDeviceTileMap = {};
    const maxCols = this._getGridCols();
    const tilesHtml = top.map(m => {
      const tid = `srch_${m.eid.replace(/[^a-zA-Z0-9_]/g, '_')}`;
      this._liveDeviceTileMap[tid] = { id: tid, name: m.fn, entity: m.eid, room: m.areaName || undefined };
      return `
        <div class="tile ${m.eid.startsWith('media_player.') ? 'is-media' : ''}" data-item-id="${tid}" data-search-result="1" style="grid-column: span 1; grid-row: span 1;">
          <div class="tile-media-bg" data-role="media-bg"></div>
          <div class="tile-fill" data-role="fill"></div>
          <div class="tile-media-prog" data-role="media-prog"><div></div></div>
          <div class="tile-badges" data-role="badges"></div>
          <div class="tile-head">
            <div class="icon-circle" data-role="icon-wrap" title="Toggle"></div>
            <div class="tile-info">
              <div class="mp-eyebrow ${m.areaName ? 'show' : ''}" data-role="eyebrow">${this._esc(m.areaName)}</div>
              <div class="tile-name" data-role="name">${this._esc(m.fn)}</div>
              <div class="tile-sub" data-role="sub">…</div>
            </div>
          </div>
        </div>`;
    }).join('');

    resWrap.style.display = 'flex';
    resWrap.innerHTML = `
      <div class="section-block" data-search-block="1">
        <div class="divider-hdr">
          <div class="divider-title">${this._t('HA entities ({value})', { value: `${matches.length}${matches.length > 36 ? '+' : ''}` })}</div>
          <div class="divider-line"></div>
        </div>
        <div class="section-grid" style="--grid-cols: ${maxCols};">${tilesHtml}</div>
      </div>`;

    resWrap.querySelectorAll('.tile[data-search-result="1"]').forEach(el => {
      const tile = this._liveDeviceTileMap[el.dataset.itemId];
      if (!tile) return;
      el.querySelector('[data-role="icon-wrap"]')?.addEventListener('click', ev => {
        ev.stopPropagation();
        this._guardAction(tile, () => this._toggleTile(tile));
      });
      el.addEventListener('contextmenu', ev => { ev.preventDefault(); this._openContextMenu(tile, ev.clientX, ev.clientY, el); });
      el.addEventListener('click', () => this._openModal(tile));
    });

    this._updateStates();
  },

  _render() {
    this._rendered = true;
    const theme = this._prefs.theme, isAdmin = Boolean(this._hass?.user?.is_admin);
    const sum = this._getCategorySummary(), tileMap = this._tileMap();
    const scenes = this._getScenes(this._activeCat ? null : this._activeTab);
    const customBg = !this._activeCat ? (this._prefs.tabBg?.[this._activeTab] || '') : '';
    const bgStyle = customBg
      ? (customBg.startsWith('http') || customBg.startsWith('/') ? `background: linear-gradient(rgba(10,12,18,0.58), rgba(10,12,18,0.72)), url("${customBg}") center/cover no-repeat;` : `background: ${customBg};`)
      : '';
    const resizeSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="13 5 19 5 19 11"></polyline><polyline points="11 19 5 19 5 13"></polyline></svg>`;

    const catDefs = [
      { id: 'lights', ico: 'mdi:lightbulb-on', lbl: 'Light', sub: sum.lights, cls: sum.lightsActive ? 'lit' : '' },
      { id: 'climate', ico: 'mdi:thermometer', lbl: 'Climate', sub: sum.climate, cls: sum.climateActive ? 'lit' : '' },
      { id: 'security', ico: 'mdi:shield-home', lbl: 'Security', sub: sum.security, cls: sum.securityActive ? 'sec-alert' : '' },
      { id: 'media', ico: 'mdi:television', lbl: 'Media', sub: sum.media, cls: sum.mediaActive ? 'lit' : '' },
      { id: 'cameras', ico: 'mdi:cctv', lbl: 'Cameras', sub: sum.cameras, cls: '' },
      { id: 'logbook', ico: 'mdi:history', lbl: 'History', sub: sum.logbook, cls: '' },
      { id: 'automations', ico: 'mdi:lightning-bolt', lbl: 'Automations', sub: sum.automations, cls: '' },
      { id: 'notifications', ico: 'mdi:bell-ring', lbl: 'Notifications', sub: sum.notifications, cls: '' }
    ];
    const catBarHtml = `<div class="cat-bar">${catDefs.map(c => `<button class="cat-pill ${c.cls} ${this._activeCat === c.id ? 'selected' : ''}" data-cat="${c.id}"><div class="cat-ico"><ha-icon icon="${c.ico}" style="--mdc-icon-size:16px;"></ha-icon></div><div><div class="cat-lbl">${c.lbl}</div><div class="cat-sub" data-cat-sub="${c.id}">${c.sub}</div></div></button>`).join('')}</div>`;

    const sceneBarHtml = (!this._activeCat || this._activeCat === 'lights') && (scenes.length || this._editMode) ? `
      <div class="scene-bar">
        ${scenes.map(sc => {
      const fn = sc.attributes?.friendly_name || sc.entity_id.split('.')[1], pic = sc.attributes?.entity_picture, cols = this._getHuePalette(sc.entity_id, sc);
      const isDyn = sc.entity_id.startsWith('script.ahgc_dyn_'), isAct = this._isSceneActive(sc), isRun = isDyn && isAct;
      return `<button class="scene-pill ${isAct ? 'active' : ''}" data-scene="${sc.entity_id}" data-search="${this._esc(fn + ' ' + sc.entity_id)}"><div class="hue-orb ${isDyn ? 'is-dyn' : ''} ${isRun ? 'is-running' : ''}" style="${pic ? '' : this._hueOrbStyle(cols)}">${pic ? `<img src="${pic}" alt="">` : ''}</div><span>${this._esc(fn)}</span></button>`;
    }).join('')}
        <button class="scene-pill" data-new-scene="1" style="padding-left:12px;">+ Scene</button>
      </div>` : '';

    const themes = [['dark-glass', 'Dark Glass'], ['light-glass', 'Light Glass'], ['midnight', 'Midnight'], ['warm', 'Warm']];
    const bgPresets = [
      ['', 'Standard'], ['linear-gradient(155deg,#0f2027,#203a43,#2c5364)', 'Ocean'],
      ['linear-gradient(155deg,#232526,#414345)', 'Graphite'], ['linear-gradient(155deg,#134e5e,#71b280)', 'Forest'],
      ['linear-gradient(155deg,#373b44,#4286f4)', 'Night Blue'], ['linear-gradient(155deg,#3a1c71,#d76d77,#ffaf7b)', 'Sunset']
    ];

    const hiddenTabs = this._prefs.hiddenTabs || [];
    const allTabs = this._getEffectiveTabs();
    const visibleTabs = this._editMode ? allTabs : allTabs.filter(t => !hiddenTabs.includes(t.id));

    const tabsHtml = visibleTabs.map((t, i) => {
      const isHid = hiddenTabs.includes(t.id);
      return `
      <button class="tab-btn ${!this._activeCat && this._activeTab === t.id ? 'active' : ''} ${isHid ? 'is-hidden' : ''}"
              data-tab="${t.id}"
              ${this._editMode && t.id !== 'all' ? 'draggable="true" data-tab-draggable="1"' : ''}>
        ${this._editMode && i > 1 ? `<span class="tab-mini" data-move-tab="${t.id}" data-dir="-1">◀</span>` : ''}
        <span>${this._esc(t.name)}</span>
        ${this._editMode && t.id !== 'all' && i < visibleTabs.length - 1 ? `<span class="tab-mini" data-move-tab="${t.id}" data-dir="1">▶</span>` : ''}
        ${this._editMode && t.id !== 'all' ? `<span class="tab-mini" data-hide-tab="${t.id}" title="${isHid ? 'Show' : 'Hide'}">${isHid ? '👁' : '🚫'}</span>` : ''}
        ${this._editMode && !t.isDefault && !t.isArea ? `<span class="tab-del" data-del-tab="${t.id}" title="Delete">✕</span>` : ''}
      </button>`;
    }).join('');

    const editBarHtml = (this._editMode && !this._activeCat) ? `
      <div class="edit-bar">
        ${themes.map(([k, lbl]) => `<button class="theme-pill ${theme === k ? 'selected' : ''}" data-theme="${k}">${lbl}</button>`).join('')}
        <input class="edit-input" data-new-tab-input="1" placeholder="New tab…">
        <button class="theme-pill" data-add-tab="1">+ Tab</button>
        <button class="theme-pill" data-add-div="1">+ Divider</button>
        <button class="theme-pill" data-add-tile="1">+ Tile</button>
        <button class="theme-pill" data-auto-discover="1">✨ Auto-detect rooms</button>
        ${this._activeTab !== 'all' ? `<button class="theme-pill ${this._showTilePicker ? 'selected' : ''}" data-toggle-picker="1">Tab tiles</button>` : ''}
        <select class="f-in" style="width:auto;padding:4px 8px;font-size:12px;" data-tab-bg-preset="1">${bgPresets.map(([v, l]) => `<option value="${v}" ${customBg === v ? 'selected' : ''}>BG: ${l}</option>`).join('')}</select>
        <input class="edit-input" data-tab-bg-url="1" value="${this._esc(customBg.startsWith('http') || customBg.startsWith('/') ? customBg : '')}" placeholder="Image URL…">
        <button class="theme-pill" data-auto-pack="1">⊞ Auto-Pack</button>
        <button class="theme-pill" data-undo-edit="1">↶ Undo</button>
        <button class="theme-pill" data-export-import="1">⇅ Backup</button>
        <div style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap;">
          ${isAdmin ? `<button class="theme-pill green" data-save-default="1">Save as default</button>` : ''}
          <button class="theme-pill" data-reset="1" style="color:#ff453a;">Reset (${this._profile})</button>
        </div>
      </div>` : '';

    const activeItems = this._getTabItems(this._activeTab);
    Object.assign(tileMap, this._liveDeviceTileMap || {});
    const displayItems = this._getAreaTabDisplayItems(this._activeTab, activeItems, tileMap);
    const activeTabName = allTabs.find(t => t.id === this._activeTab)?.name || '';
    const pickerHtml = (this._editMode && !this._activeCat && this._showTilePicker && this._activeTab !== 'all') ? `
      <div class="picker-box">${this._allTiles().map(t => `<button class="theme-pill ${activeItems.includes(t.id) ? 'selected' : ''}" data-pick-tile="${t.id}">${activeItems.includes(t.id) ? '✓ ' : '+ '}${this._esc(t.name)}</button>`).join('')}</div>` : '';

    let mainHtml = '', sections = [];

    if (this._activeCat === 'cameras') {
      const cams = this._hass ? Object.values(this._hass.states).filter(s => s.entity_id.startsWith('camera.') && !this._isEntityHiddenInHA(s.entity_id) && !this._isTileHidden(s.entity_id)) : [];
      mainHtml = `<div class="panel-hdr"><div class="divider-title">${this._t('Cameras ({count})', { count: cams.length })}</div><button class="theme-pill" data-refresh-cams="1">↻ Refresh</button></div>
        <div class="cam-grid">${cams.map(c => {
        const pic = c.attributes?.entity_picture || '', fn = c.attributes?.friendly_name || c.entity_id;
        return `<div class="cam-card" data-open-cam="${c.entity_id}" data-search="${this._esc(fn + ' ' + c.entity_id)}"><img data-cam-img="${c.entity_id}" src="${pic ? `${pic}${pic.includes('?') ? '&' : '?'}t=${this._camTick}` : ''}" alt="${this._esc(fn)}"><div class="cam-cap"><span>${this._esc(fn)}</span><span class="sub-lbl">${this._esc(c.state)}</span></div></div>`;
      }).join('') || '<div class="sub-lbl">No cameras found.</div>'}</div>`;
    } else if (this._activeCat === 'logbook') {
      mainHtml = `<div class="panel-hdr"><div class="divider-title">Activity log (24h)</div><button class="theme-pill" data-reload-log="1">↻ Reload</button></div><div class="log-list" data-global-log="1"><div class="sub-lbl">Loading…</div></div>`;
    } else if (this._activeCat === 'automations') {
      const autos = this._hass ? Object.values(this._hass.states).filter(s => s.entity_id.startsWith('automation.') && !this._isEntityHiddenInHA(s.entity_id) && !this._isNotificationAutomation(s)).sort((a, b) => (a.attributes?.friendly_name || a.entity_id).localeCompare(b.attributes?.friendly_name || b.entity_id)) : [];
      mainHtml = `
        <div class="panel-hdr"><div class="divider-title">${this._t('Automations ({count})', { count: autos.length })}</div><div style="display:flex;gap:8px;"><button class="theme-pill" data-open-ha-autos="1">⚙️ HA list</button><button class="pill-action on" data-new-auto="1">+ New automation</button></div></div>
        <div class="auto-list">${autos.map(a => {
        const on = a.state === 'on', fn = a.attributes?.friendly_name || a.entity_id, aid = a.attributes?.id || '';
        const last = a.attributes?.last_triggered ? new Date(a.attributes.last_triggered).toLocaleString(this._i18nLocale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'Never';
        return `<div class="auto-row ${on ? 'on' : ''}" data-search="${this._esc(fn + ' ' + a.entity_id)}"><div class="auto-info"><div class="auto-name">${this._esc(fn)}</div><div class="auto-sub">${this._t('Last: {value}', { value: last })}</div></div><div class="auto-acts"><button class="q-btn" data-run-auto="${a.entity_id}">▶</button><button class="q-btn" data-edit-auto="${a.entity_id}">✎</button>${aid ? `<button class="q-btn" data-ha-edit-auto="${aid}" title="HA Editor">⚙️</button>` : ''}<button class="ios-switch ${on ? 'on' : ''}" data-tog-auto="${a.entity_id}"></button></div></div>`;
      }).join('')}</div>`;
    } else if (this._activeCat === 'notifications') {
      const mainDev = this._getUserMainDevice();
      const rules = this._getNotificationAutomations(this._showAllNotifies);
      const proxyRules = this._getProxyNotifyRules(this._showAllNotifies);
      mainHtml = `
        <div class="panel-hdr">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <div class="divider-title">Notifications</div>
            <span class="device-pill">📱 notify.${this._esc(mainDev)}</span>
            <button class="theme-pill ${this._showAllNotifies ? 'selected' : ''}" data-tog-all-notifies="1">All users</button>
          </div>
          <button class="pill-action on" data-new-notify="1">+ New notification</button>
        </div>
        <div class="auto-list">
          ${rules.map(a => {
        const on = a.state === 'on', fn = a.attributes?.friendly_name || a.entity_id, aid = a.attributes?.id || '';
        return `<div class="auto-row ${on ? 'on' : ''}" data-search="${this._esc(fn + ' ' + a.entity_id)}"><div class="auto-info"><div class="auto-name">${this._esc(fn)}</div><div class="auto-sub">${this._esc(a.entity_id)}</div></div><div class="auto-acts"><button class="q-btn" data-run-auto="${a.entity_id}">▶</button><button class="q-btn" data-edit-notify="${a.entity_id}">✎</button>${aid ? `<button class="q-btn" data-ha-edit-auto="${aid}">⚙️</button>` : ''}<button class="ios-switch ${on ? 'on' : ''}" data-tog-auto="${a.entity_id}"></button></div></div>`;
      }).join('')}
          ${proxyRules.map(r => `<div class="auto-row on" data-search="${this._esc(r.t + ' ' + r.e)}"><div class="auto-info"><div class="auto-name">${r.u ? '🚨' : '🔔'} ${this._esc(r.t)} (${this._esc((r.a ? r.a + ' ' : '') + r.to)})</div><div class="auto-sub">${this._esc(r.e)} (Proxy)</div></div><div class="auto-acts"><button class="q-btn" style="color:#ff453a;" data-del-proxy="${this._esc(r.id)}">✕</button></div></div>`).join('')}
        </div>
        ${!rules.length && !proxyRules.length ? '<div class="sub-lbl" style="padding:14px 4px;">No notifications have been set up yet.</div>' : ''}`;
    } else {
      const isAutoCat = Boolean(this._activeCat);
      sections = isAutoCat ? this._buildRoomGroupedSections(this._activeCat) : this._buildSections(displayItems);
      const maxCols = this._getGridCols();
      const allowEdit = this._editMode && !isAutoCat;
      const allowAutoHide = this._editMode && isAutoCat && isAdmin;

      const catHeaderAction = this._activeCat === 'lights'
        ? `<div class="panel-hdr"><div><div class="divider-title">Lights by room</div>${allowAutoHide ? '<div class="sub-lbl">✕ hides a device · 👁 shows it again</div>' : ''}</div><button class="pill-action" data-all-lights-off="1">Turn all lights off</button></div>`
        : (isAutoCat ? `<div class="panel-hdr"><div><div class="divider-title">${this._t('{category} by room', { category: this._t(catDefs.find(c => c.id === this._activeCat)?.lbl || '') })}</div>${allowAutoHide ? '<div class="sub-lbl">✕ hides a device · 👁 shows it again</div>' : ''}</div><button class="theme-pill" data-clear-cat="1">Back</button></div>` : '');

      const tabStatusHtml = !isAutoCat && this._activeTab !== 'all'
        ? `<div class="panel-hdr room-tab-header"><div class="divider-title">${this._esc(activeTabName)}</div>${this._renderGroupStatusHtml(activeItems, activeTabName)}</div>`
        : '';

      const hideScope = isAutoCat ? null : this._activeTab;
      const sectionsHtml = sections.map((sec, sIdx) => {
        const visibleIds = sec.items.filter(tid => tileMap[tid] && (allowEdit || allowAutoHide || !(isAutoCat ? this._isCatTileHidden(tileMap[tid]) : this._isTileHidden(tid, hideScope))));
        const posMap = isAutoCat ? null : this._resolveSectionPositions(this._activeTab, visibleIds, tileMap, maxCols);

        const tilesHtml = visibleIds.map(tid => {
          const tile = tileMap[tid];
          const hidden = isAutoCat ? this._isCatTileHidden(tile) : this._isTileHidden(tile.id, hideScope);
          const sz = isAutoCat ? { c: 1, r: 1 } : this._getTileSize(tile);
          const c = Math.min(sz.c, maxCols), r = sz.r, isLarge = c >= 2 && r >= 2, isXl = c >= 3 || r >= 3;
          const pos = posMap?.[tid];
          const gridStyle = pos
            ? `grid-column: ${pos.col} / span ${c}; grid-row: ${pos.row} / span ${r};`
            : `grid-column: span ${c}; grid-row: span ${r};`;
          const extra = this._renderTileExtra(tile, { c, r });
          const searchHay = `${tile.name || ''} ${tile.entity || ''} ${(tile.entities || []).join(' ')} ${this._getAreaName(tile)}`;
          return `
            <div class="tile ${isLarge ? 'is-large' : ''} ${isXl ? 'is-xl' : ''} ${tile.entity?.startsWith('media_player.') ? 'is-media' : ''} ${hidden ? 'is-hidden' : ''}" data-item-id="${tile.id}" data-col="${pos?.col || ''}" data-row="${pos?.row || ''}" data-search="${this._esc(searchHay)}" style="${gridStyle}">
              <div class="tile-media-bg" data-role="media-bg"></div>
              <div class="tile-fill" data-role="fill"></div>
              <div class="tile-media-prog" data-role="media-prog"><div></div></div>
              ${allowEdit ? `<div class="edit-top"><button class="mini-btn" data-edit-tile="${tile.id}">✎</button><button class="mini-btn" data-hide-tile="${tile.id}">${hidden ? '👁' : '✕'}</button></div><div class="size-badge">${c}×${r}</div><div class="resize-handle" data-resize-id="${tile.id}">${resizeSvg}</div>` : (allowAutoHide ? `<div class="edit-top"><button class="mini-btn" data-hide-tile="${tile.id}" title="${hidden ? 'Show' : 'Hide'}">${hidden ? '👁' : '✕'}</button></div>` : '')}
              <div class="tile-badges" data-role="badges"></div>
              <div class="tile-head"><div class="icon-circle" data-role="icon-wrap" title="Toggle"></div><div class="tile-info"><div class="mp-eyebrow" data-role="eyebrow"></div><div class="tile-name" data-role="name">${this._esc(tile.name)}</div><div class="tile-sub" data-role="sub">…</div></div>${c >= 2 && r === 1 ? extra : ''}</div>
              ${isLarge ? extra : ''}
            </div>`;
        }).join('');

        if (!sec.dividerId && !sec.roomTitle && !tilesHtml && !allowEdit) return '';
        return `
          <div class="section-block" data-section-idx="${sIdx}" data-divider-id="${sec.dividerId || ''}">
            ${sec.roomTitle ? `<div class="divider-hdr"><div class="divider-title">${this._esc(sec.roomTitle)}</div>${this._renderGroupStatusHtml(sec.items, sec.roomTitle)}<div class="divider-line"></div></div>` : (sec.dividerId ? `<div class="divider-hdr">${allowEdit ? `<button class="mini-btn" data-move-sec="${sIdx}" data-dir="-1">▲</button><button class="mini-btn" data-move-sec="${sIdx}" data-dir="1">▼</button><input class="divider-input" data-div-title="${sec.dividerId}" value="${this._esc(sec.title)}"><div class="divider-line"></div><button class="mini-btn" data-del-div="${sec.dividerId}">✕</button>` : `<div class="divider-title">${this._esc(sec.title)}</div>${this._renderGroupStatusHtml(sec.items, sec.title)}<div class="divider-line"></div>`}</div>` : '')}
            <div class="section-grid ${allowEdit ? 'edit-grid' : ''} ${!tilesHtml && allowEdit ? 'empty-edit' : ''}" data-section-grid="${sIdx}" style="--grid-cols: ${maxCols};">${tilesHtml}</div>
          </div>`;
      }).join('');
      mainHtml = `${catHeaderAction}${tabStatusHtml}<div class="sections-wrap">${sectionsHtml}</div>`;
    }
    const prevTabScroll = this.shadowRoot.querySelector('.tabs')?.scrollLeft || 0;
    const prevCatScroll = this.shadowRoot.querySelector('.cat-bar')?.scrollLeft || 0;

    this.shadowRoot.innerHTML = `
      ${this._getStyles()}
      <div class="wrap theme-${theme}" style="${bgStyle}">
        <div class="header">
          <div style="display:flex;align-items:center;gap:10px;"><div class="title">${this._esc(this._config.title || 'Home')}</div>${this._editMode ? `<span class="profile-tag">${this._profile}${isAdmin ? ' · Admin' : ''}</span>` : ''}</div>
          <div class="hdr-right">
            <input class="search-in" data-search-input="1" value="${this._esc(this._searchQuery)}" placeholder="🔍 Search…">
            ${this._editMode ? `
              <button class="hdr-circle-btn" data-open-plus="1" title="Add">+</button>
              <button class="icon-btn active" data-toggle-edit="1">✓ Done</button>
            ` : `
              <button class="hdr-circle-btn" data-open-plus="1" title="Add">+</button>
              <button class="hdr-circle-btn" data-open-more="1" title="Menu">⋯</button>
            `}
          </div>
        </div>
        ${catBarHtml}
        <div class="tabs">${tabsHtml}</div>
        ${sceneBarHtml}
        ${editBarHtml}
        ${pickerHtml}
        <div class="alerts" data-role="alerts"></div>
        <div class="sections-wrap" data-role="search-results" style="margin-bottom:14px;display:none;"></div>
        ${mainHtml}
      </div>`;

    this._bindEvents(tileMap, sections);
    const tabsEl = this.shadowRoot.querySelector('.tabs');
    if (tabsEl && prevTabScroll) tabsEl.scrollLeft = prevTabScroll;
    if (this._scrollTabIntoView) {
      this._scrollTabIntoView = false;
      tabsEl?.querySelector('.tab-btn.active')?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
    const catEl = this.shadowRoot.querySelector('.cat-bar');
    if (catEl && prevCatScroll) catEl.scrollLeft = prevCatScroll;
    this._updateStates();
    if (this._searchQuery) this._applySearchFilter();

    if (this._activeCat === 'logbook') {
      const box = this.shadowRoot.querySelector('[data-global-log]');
      this._fetchLogbook(null).then(items => {
        if (!box?.isConnected) return;
        box.innerHTML = items.length ? items.map(ev => `<div class="log-row"><div><b>${this._esc(ev.name || ev.entity_id || 'System')}</b> <span class="sub-lbl">${this._esc(ev.state || ev.message || '')}</span></div><span class="sub-lbl">${new Date(ev.when).toLocaleTimeString(this._i18nLocale, { hour: '2-digit', minute: '2-digit' })}</span></div>`).join('') : '<div class="sub-lbl">No events.</div>';
      });
    }
  },

  _bindEvents(tileMap, sections) {
    const root = this.shadowRoot;
    root.querySelectorAll('.tabs, .cat-bar, .scene-bar').forEach(bar => {
      // Mausrad vertikal -> horizontal scrollen (Desktop)
      bar.addEventListener('wheel', e => {
        if (bar.scrollWidth <= bar.clientWidth) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          bar.scrollLeft += e.deltaY;
        }
      }, { passive: false });

      // hass-swipe-navigation blocken (Mobile)
      bar.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
      bar.addEventListener('touchmove', e => e.stopPropagation(), { passive: true });

      // Maus-Drag zum Scrollen (außer auf draggable Edit-Tabs)
      let drag = null;
      bar.addEventListener('pointerdown', e => {
        if (e.pointerType !== 'mouse' || e.button !== 0 || e.target.closest('[data-tab-draggable="1"]')) return;
        drag = { x: e.clientX, left: bar.scrollLeft, moved: false };
      });
      bar.addEventListener('pointermove', e => {
        if (!drag) return;
        const dx = e.clientX - drag.x;
        if (Math.abs(dx) > 5) drag.moved = true;
        if (drag.moved) bar.scrollLeft = drag.left - dx;
      });
      const endDrag = () => { drag = null; };
      bar.addEventListener('pointerup', endDrag);
      bar.addEventListener('pointerleave', endDrag);
    });
    root.querySelector('[data-search-input]')?.addEventListener('input', e => { this._searchQuery = e.target.value.trim().toLowerCase(); this._applySearchFilter(); });
    root.querySelector('[data-open-plus]')?.addEventListener('click', e => this._openHeaderMenu('plus', e.currentTarget));
    root.querySelector('[data-open-more]')?.addEventListener('click', e => this._openHeaderMenu('more', e.currentTarget));
    root.querySelector('[data-toggle-edit]')?.addEventListener('click', () => { this._editMode = !this._editMode; this._showTilePicker = false; this._render(); });
    root.querySelector('[data-auto-pack]')?.addEventListener('click', () => this._autoPackGrid());
    root.querySelector('[data-undo-edit]')?.addEventListener('click', () => this._undoLastEdit());

    root.querySelectorAll('[data-tab]').forEach(btn => btn.addEventListener('click', () => {
      this._activeCat = null;
      this._activeTab = btn.dataset.tab;
      this._setHashForTab(this._activeTab);
      this._render();
    }));

    root.querySelectorAll('[data-scene]').forEach(btn => {
      const sid = btn.dataset.scene;
      let lpTimer = null, lpFired = false, sx = 0, sy = 0;
      btn.addEventListener('pointerdown', ev => {
        if (ev.button === 2) return;
        sx = ev.clientX; sy = ev.clientY; lpFired = false;
        lpTimer = setTimeout(() => {
          lpFired = true;
          this._haptic('medium');
          this._openSceneModal(sid);
        }, 500);
      });
      const cancelLp = () => clearTimeout(lpTimer);
      btn.addEventListener('pointerup', cancelLp);
      btn.addEventListener('pointerleave', cancelLp);
      btn.addEventListener('pointermove', ev => { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) cancelLp(); });
      btn.addEventListener('contextmenu', ev => { ev.preventDefault(); cancelLp(); this._openSceneModal(sid); });
      btn.addEventListener('click', () => {
        if (lpFired) return;
        if (this._editMode) this._openSceneModal(sid);
        else this._activateScene(sid);
      });
    });
    root.querySelector('[data-new-scene]')?.addEventListener('click', () => this._openSceneModal(null));

    root.querySelectorAll('[data-cat]').forEach(btn => btn.addEventListener('click', () => { this._activeCat = this._activeCat === btn.dataset.cat ? null : btn.dataset.cat; this._render(); }));
    root.querySelector('[data-clear-cat]')?.addEventListener('click', () => { this._activeCat = null; this._render(); });
    root.querySelector('[data-all-lights-off]')?.addEventListener('click', () => this._allLightsOff());
    root.querySelector('[data-refresh-cams]')?.addEventListener('click', () => { this._camTick = Date.now(); this._refreshCameras(); });
    root.querySelectorAll('[data-open-cam]').forEach(c => c.addEventListener('click', () => this._openCameraStreamModal(c.dataset.openCam)));
    root.querySelector('[data-reload-log]')?.addEventListener('click', () => { delete this._logCache.__all__; this._render(); });

    root.querySelectorAll('[data-room-off]').forEach(b => b.addEventListener('click', ev => {
      ev.stopPropagation();
      this._haptic('medium');
      b.dataset.roomOff.split(',').filter(Boolean).forEach(eid => this._call(eid.split('.')[0], 'turn_off', { entity_id: eid }));
      this._toast('Room lights turned off');
    }));
    root.querySelectorAll('[data-room-vac]').forEach(b => b.addEventListener('click', ev => {
      ev.stopPropagation();
      const [ent, seg] = b.dataset.roomVac.split('|');
      this._cleanVacuumRooms(ent, [seg]);
    }));
    root.querySelectorAll('[data-room-area]').forEach(b => b.addEventListener('click', ev => {
      ev.stopPropagation();
      const [ent, areaId] = b.dataset.roomArea.split('|');
      this._cleanVacuumArea(ent, areaId);
    }));

    root.querySelector('[data-open-ha-autos]')?.addEventListener('click', () => this._navigate('/config/automation/dashboard'));
    root.querySelector('[data-new-auto]')?.addEventListener('click', () => this._openAutomationModal(null));
    root.querySelectorAll('[data-edit-auto]').forEach(b => b.addEventListener('click', () => this._openAutomationModal(b.dataset.editAuto)));
    root.querySelectorAll('[data-ha-edit-auto]').forEach(b => b.addEventListener('click', () => this._navigate(`/config/automation/edit/${b.dataset.haEditAuto}`)));
    root.querySelectorAll('[data-run-auto]').forEach(b => b.addEventListener('click', () => { this._call('automation', 'trigger', { entity_id: b.dataset.runAuto }); this._toast('Executed'); }));
    root.querySelectorAll('[data-tog-auto]').forEach(b => b.addEventListener('click', () => { this._call('automation', 'toggle', { entity_id: b.dataset.togAuto }); b.classList.toggle('on'); }));

    root.querySelector('[data-new-notify]')?.addEventListener('click', () => this._openNotifyModal(''));
    root.querySelectorAll('[data-edit-notify]').forEach(b => b.addEventListener('click', () => this._openNotifyModal('', b.dataset.editNotify)));
    root.querySelectorAll('[data-del-proxy]').forEach(b => b.addEventListener('click', () => this._deleteProxyNotifyRule(b.dataset.delProxy)));
    root.querySelector('[data-tog-all-notifies]')?.addEventListener('click', () => { this._showAllNotifies = !this._showAllNotifies; this._render(); });
    root.querySelectorAll('[data-hide-tab]').forEach(btn => btn.addEventListener('click', ev => {
      ev.stopPropagation();
      const id = btn.dataset.hideTab;
      if (!Array.isArray(this._prefs.hiddenTabs)) this._prefs.hiddenTabs = [];
      const set = new Set(this._prefs.hiddenTabs);
      set.has(id) ? set.delete(id) : set.add(id);
      this._prefs.hiddenTabs = [...set];
      if (set.has(this._activeTab)) this._activeTab = 'all';
      this._savePrefs();
      this._render();
    }));
    root.querySelectorAll('[data-del-tab]').forEach(btn => btn.addEventListener('click', ev => {
      ev.stopPropagation(); const id = btn.dataset.delTab;
      this._prefs.tabs = this._prefs.tabs.filter(t => t.id !== id); delete this._prefs.tabItems[id];
      if (this._activeTab === id) this._activeTab = 'all'; this._savePrefs(); this._render();
    }));
    const addTab = () => {
      const inp = root.querySelector('[data-new-tab-input]'), name = (inp?.value || '').trim() || `Tab ${this._prefs.tabs.length}`, id = 'tab_' + Date.now();
      this._prefs.tabs.push({ id, name }); this._prefs.tabItems[id] = []; this._activeTab = id; this._showTilePicker = true; this._savePrefs(); this._render();
    };
    root.querySelector('[data-add-tab]')?.addEventListener('click', addTab);
    root.querySelector('[data-new-tab-input]')?.addEventListener('keydown', e => { if (e.key === 'Enter') addTab(); });

    root.querySelector('[data-tab-bg-preset]')?.addEventListener('change', e => { this._prefs.tabBg[this._activeTab] = e.target.value; this._savePrefs(); this._render(); });
    root.querySelector('[data-tab-bg-url]')?.addEventListener('change', e => { this._prefs.tabBg[this._activeTab] = e.target.value.trim(); this._savePrefs(); this._render(); });

    root.querySelector('[data-add-div]')?.addEventListener('click', () => {
      const id = 'div_' + Date.now(); this._prefs.dividers[id] = { id, title: 'Section' };
      if (!Array.isArray(this._prefs.tabItems[this._activeTab])) this._prefs.tabItems[this._activeTab] = [];
      this._prefs.tabItems[this._activeTab].push(id); this._savePrefs(); this._render();
    });
    root.querySelectorAll('[data-div-title]').forEach(inp => inp.addEventListener('change', () => { const d = this._prefs.dividers[inp.dataset.divTitle]; if (d) { d.title = inp.value || 'Section'; this._savePrefs(); } }));
    root.querySelectorAll('[data-del-div]').forEach(btn => btn.addEventListener('click', ev => {
      ev.stopPropagation(); const id = btn.dataset.delDiv; delete this._prefs.dividers[id];
      for (const k of Object.keys(this._prefs.tabItems)) this._prefs.tabItems[k] = (this._prefs.tabItems[k] || []).filter(x => x !== id);
      this._savePrefs(); this._render();
    }));
    root.querySelectorAll('[data-move-sec]').forEach(btn => btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.moveSec), target = idx + Number(btn.dataset.dir);
      if (target < 1 || target >= sections.length) return;
      const copy = [...sections];[copy[idx], copy[target]] = [copy[target], copy[idx]];
      const flat = []; copy.forEach(s => { if (s.dividerId) flat.push(s.dividerId); flat.push(...s.items); });
      this._prefs.tabItems[this._activeTab] = flat; this._savePrefs(); this._render();
    }));

    root.querySelector('[data-add-tile]')?.addEventListener('click', () => this._openTileEditor(null));
    root.querySelector('[data-auto-discover]')?.addEventListener('click', () => this._autoDiscoverFromHA());
    root.querySelector('[data-export-import]')?.addEventListener('click', () => this._openExportImportModal());
    root.querySelectorAll('[data-edit-tile]').forEach(btn => btn.addEventListener('click', ev => { ev.stopPropagation(); this._openTileEditor(tileMap[btn.dataset.editTile]); }));
    root.querySelectorAll('[data-hide-tile]').forEach(btn => {
      let delTimer = null, delFired = false;
      btn.addEventListener('pointerdown', ev => {
        if (this._activeCat) return;
        ev.stopPropagation();
        delFired = false;
        delTimer = setTimeout(() => {
          delFired = true;
          const id = btn.dataset.hideTile;
          this._pushUndo('Tile deleted');
          this._prefs.customTiles[id] = { _deleted: true };
          for (const k of Object.keys(this._prefs.tabItems)) {
            this._prefs.tabItems[k] = (this._prefs.tabItems[k] || []).filter(x => x !== id);
          }
          this._haptic('warning');
          this._savePrefs();
          this._render();
          this._toast('Tile deleted', false, () => this._undoLastEdit());
        }, 650);
      });
      const cancelDel = () => clearTimeout(delTimer);
      btn.addEventListener('pointerup', cancelDel);
      btn.addEventListener('pointerleave', cancelDel);
      btn.addEventListener('pointercancel', cancelDel);
      btn.addEventListener('click', ev => {
        if (delFired) { ev.stopPropagation(); return; }
        if (this._activeCat && (!this._editMode || !this._hass?.user?.is_admin)) return;
        ev.stopPropagation();
        this._pushUndo('Visibility changed');
        const id = btn.dataset.hideTile;
        let hid;
        if (this._activeCat) {
        const t = tileMap[id];
        const wasHidden = t ? this._isCatTileHidden(t) : this._isTileHidden(id);
        const set = new Set(this._prefs.hidden || []);
        hid = !wasHidden;
        hid ? set.add(id) : set.delete(id);
        this._prefs.hidden = [...set];
        if (!hid && t) {
          const areaId = this._getTileAreaId(t);
          if (areaId) {
            const areaTab = `area_${areaId}`;
            const slug = t.entity ? t.entity.replace(/[^a-zA-Z0-9_]/g, '_') : null;
            const rmSet = new Set([id, ...(slug ? [`main_${slug}`, `auto_${slug}`] : [])]);
            if (Array.isArray(this._prefs.hiddenByTab?.[areaTab])) {
              this._prefs.hiddenByTab[areaTab] = this._prefs.hiddenByTab[areaTab].filter(x => !rmSet.has(x));
            }
            if (Array.isArray(this._prefs.removedByTab?.[areaTab])) {
              this._prefs.removedByTab[areaTab] = this._prefs.removedByTab[areaTab].filter(x => !rmSet.has(x));
            }
          }
        }
      } else {
          if (!this._prefs.hiddenByTab) this._prefs.hiddenByTab = {};
          const set = new Set(this._prefs.hiddenByTab[this._activeTab] || []);
          hid = !set.has(id);
          hid ? set.add(id) : set.delete(id);
          this._prefs.hiddenByTab[this._activeTab] = [...set];
        }
        this._savePrefs(); this._render();
        if (hid) this._toast(this._activeCat ? 'Tile hidden' : 'Hidden in this tab', false, () => this._undoLastEdit());
      })
    });
    root.querySelector('[data-toggle-picker]')?.addEventListener('click', () => { this._showTilePicker = !this._showTilePicker; this._render(); });
    root.querySelectorAll('[data-pick-tile]').forEach(btn => btn.addEventListener('click', () => {
      const tid = btn.dataset.pickTile, list = this._prefs.tabItems[this._activeTab] || [];
      this._prefs.tabItems[this._activeTab] = list.includes(tid) ? list.filter(x => x !== tid) : [...list, tid]; this._savePrefs(); this._render();
    }));
    root.querySelectorAll('[data-theme]').forEach(btn => btn.addEventListener('click', () => { this._prefs.theme = btn.dataset.theme; this._savePrefs(); this._render(); }));
    root.querySelector('[data-save-default]')?.addEventListener('click', () => this._saveAsDefault());
    root.querySelector('[data-reset]')?.addEventListener('click', () => this._resetPrefs());

    if (this._editMode && !this._activeCat) {
      this._bindEditInteractions(tileMap);
      return;
    }

    root.querySelectorAll('[data-inline-bri]').forEach(sl => { sl.addEventListener('click', e => e.stopPropagation()); sl.addEventListener('change', e => { e.stopPropagation(); const v = Number(sl.value); v <= 0 ? this._call('light', 'turn_off', { entity_id: sl.dataset.inlineBri }) : this._call('light', 'turn_on', { entity_id: sl.dataset.inlineBri, brightness_pct: v }); }); });
    root.querySelectorAll('[data-inline-group-bri]').forEach(sl => {
      const t = tileMap[sl.dataset.inlineGroupBri];
      if (!t?.entities) return;
      let snap = null, startAvg = 0;
      const takeSnap = () => {
        if (snap) return;
        const info = this._getGroupBrightnessInfo(t.entities);
        snap = info.snap;
        startAvg = info.avg;
      };
      sl.addEventListener('click', e => e.stopPropagation());
      sl.addEventListener('pointerdown', e => { e.stopPropagation(); takeSnap(); });
      sl.addEventListener('keydown', takeSnap);
      sl.addEventListener('change', e => {
        e.stopPropagation();
        takeSnap();
        this._applyProportionalBrightness(snap, startAvg, Number(sl.value));
        snap = null;
      });
    });
    root.querySelectorAll('[data-inline-vol]').forEach(sl => {
      sl.addEventListener('click', e => e.stopPropagation());
      sl.addEventListener('pointerdown', e => e.stopPropagation());
      sl.addEventListener('input', e => { e.stopPropagation(); sl.style.setProperty('--val', `${sl.value}%`); });
      sl.addEventListener('change', e => { e.stopPropagation(); this._call('media_player', 'volume_set', { entity_id: sl.dataset.inlineVol, volume_level: Number(sl.value) / 100 }); });
    });
    root.querySelectorAll('[data-q-temp]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); const cur = Number(this._hass.states[b.dataset.eid]?.attributes?.temperature ?? 20); this._call('climate', 'set_temperature', { entity_id: b.dataset.eid, temperature: Math.round((cur + Number(b.dataset.qTemp)) * 2) / 2 }); }));
    root.querySelectorAll('[data-q-mp]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      this._haptic('light');
      const act = b.dataset.qMp, eid = b.dataset.eid;
      this._call('media_player', act, { entity_id: eid });
      if (act === 'media_play_pause') {
        const ico = b.querySelector('ha-icon');
        if (ico) ico.setAttribute('icon', ico.getAttribute('icon') === 'mdi:pause' ? 'mdi:play' : 'mdi:pause');
      }
      this._refreshMediaEntity?.(eid, 'action', 900);
    }));
    root.querySelectorAll('[data-q-vac]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); this._call('vacuum', b.dataset.qVac, { entity_id: b.dataset.eid }); }));
    root.querySelectorAll('[data-q-mower]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); this._call('lawn_mower', b.dataset.qMower, { entity_id: b.dataset.eid }); }));
    root.querySelectorAll('[data-q-cov]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); this._call('cover', b.dataset.qCov, { entity_id: b.dataset.eid }); }));
    root.querySelectorAll('[data-q-toggle]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); this._toggleEntity(b.dataset.qToggle); }));

    this._tileIo?.disconnect();
    this._tileIo = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (!en.isIntersecting) return;
        const t = tileMap[en.target.dataset.itemId];
        if (t?.entity) this._fetchRelatedAutomations(t.entity);
        this._tileIo.unobserve(en.target);
      });
    }, { rootMargin: '120px' }) : null;

    root.querySelectorAll('.tile').forEach(el => {
      const tile = tileMap[el.dataset.itemId];
      if (!tile) return;
      if (this._tileIo && tile.entity) this._tileIo.observe(el);

      el.querySelector('[data-role="icon-wrap"]')?.addEventListener('click', ev => {
        ev.stopPropagation();
        this._guardAction(tile, () => this._toggleTile(tile));
      });

      const dom = tile.entity ? tile.entity.split('.')[0] : null;
      const canSlide = !tile.pin && !tile.confirm && (
        (dom === 'light' && this._isLightDimmable(tile.entity)) ||
        (Array.isArray(tile.entities) && tile.entities.some(e => e.startsWith('light.') && this._isLightDimmable(e))) ||
        (dom === 'cover' && this._hass?.states[tile.entity]?.attributes?.current_position != null) ||
        (dom === 'fan' && (Number(this._hass?.states[tile.entity]?.attributes?.supported_features || 0) & 1) !== 0)
      );

      let lpTimer = null, lpFired = false, sliding = false, sx = 0, sy = 0, lastSend = 0, gSnap = null, gStartAvg = 0;
      const fillEl = el.querySelector('[data-role="fill"]'), subEl = el.querySelector('[data-role="sub"]');

      const applySlide = (clientX, commit) => {
        const r = el.getBoundingClientRect();
        const pct = Math.max(0, Math.min(100, Math.round(((clientX - r.left) / r.width) * 100)));
        if (fillEl) fillEl.style.width = `${pct}%`;
        if (subEl) subEl.textContent = pct > 0 ? `${pct}%` : 'Off';
        const now = Date.now();
        if (!commit && now - lastSend < 120) return;
        lastSend = now;
        if (Array.isArray(tile.entities)) {
          if (!gSnap) { const info = this._getGroupBrightnessInfo(tile.entities); gSnap = info.snap; gStartAvg = info.avg; }
          this._applyProportionalBrightness(gSnap, gStartAvg, pct);
          if (commit) gSnap = null;
        } else if (dom === 'light') {
          pct <= 0 ? this._call('light', 'turn_off', { entity_id: tile.entity }) : this._call('light', 'turn_on', { entity_id: tile.entity, brightness_pct: pct });
        } else if (dom === 'cover') {
          this._call('cover', 'set_cover_position', { entity_id: tile.entity, position: pct });
        } else if (dom === 'fan') {
          pct <= 0 ? this._call('fan', 'turn_off', { entity_id: tile.entity }) : this._call('fan', 'set_percentage', { entity_id: tile.entity, percentage: pct });
        }
      };

      el.addEventListener('pointerdown', ev => {
        if (ev.button === 2 || ev.target.closest('button, input, select, .sched-inline, .todo-wrap')) return;
        sx = ev.clientX; sy = ev.clientY; lpFired = false; sliding = false;
        lpTimer = setTimeout(() => { lpFired = true; this._openContextMenu(tile, ev.clientX, ev.clientY, el); }, 520);
      });
      el.addEventListener('pointermove', ev => {
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (Math.hypot(dx, dy) > 8) clearTimeout(lpTimer);
        if (canSlide && !lpFired && (ev.buttons || ev.pointerType !== 'mouse')) {
          if (!sliding && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            sliding = true; el.classList.add('is-sliding');
            try { el.setPointerCapture(ev.pointerId); } catch { }
          }
          if (sliding) applySlide(ev.clientX, false);
        }
      });
      const endPtr = ev => {
        clearTimeout(lpTimer);
        if (sliding) {
          applySlide(ev.clientX, true);
          el.classList.remove('is-sliding');
          setTimeout(() => { sliding = false; }, 60);
        }
      };
      el.addEventListener('pointerup', endPtr);
      el.addEventListener('pointercancel', endPtr);
      el.addEventListener('contextmenu', ev => { ev.preventDefault(); clearTimeout(lpTimer); this._openContextMenu(tile, ev.clientX, ev.clientY, el); });

      el.addEventListener('click', ev => {
        if (lpFired || sliding || ev.target.closest('.sched-inline, .todo-wrap')) return;
        this._openModal(tile);
      });
    });

    const wrapEl = root.querySelector('.wrap');
    if (wrapEl && !this._editMode && !this._activeCat) {
      let swX = 0, swY = 0, swActive = false;
      wrapEl.addEventListener('pointerdown', e => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (e.target.closest('input, select, textarea, button, .tabs, .cat-bar, .scene-bar, .hist-stage, .ha-map-host, .sched-inline, .todo-wrap')) return;
        swX = e.clientX;
        swY = e.clientY;
        swActive = true;
      }, { passive: true });

      wrapEl.addEventListener('pointerup', e => {
        if (!swActive) return;
        swActive = false;
        if (root.querySelector('.tile.is-sliding')) return;
        const dx = e.clientX - swX;
        const dy = e.clientY - swY;
        if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.8) return;

        const visTabs = this._getEffectiveTabs().filter(t => !(this._prefs.hiddenTabs || []).includes(t.id));
        const idx = visTabs.findIndex(t => t.id === this._activeTab);
        if (idx === -1) return;
        const nextIdx = dx < 0 ? idx + 1 : idx - 1;
        if (nextIdx < 0 || nextIdx >= visTabs.length) return;

        this._haptic('light');
        this._activeCat = null;
        this._activeTab = visTabs[nextIdx].id;
        this._scrollTabIntoView = true;
        this._setHashForTab(this._activeTab);
        this._render();
      }, { passive: true });

      wrapEl.addEventListener('pointercancel', () => { swActive = false; }, { passive: true });
    }
  },

  _updateStates() {
    if (!this._hass || !this._config) return;
    const root = this.shadowRoot;
    const sum = this._getCategorySummary();
    for (const k of ['lights', 'climate', 'security', 'media', 'cameras', 'logbook', 'automations', 'notifications']) {
      const el = root.querySelector(`[data-cat-sub="${k}"]`);
      if (el) el.textContent = sum[k];
      const pill = el?.closest('.cat-pill');
      if (pill) {
        if (k === 'security') pill.classList.toggle('sec-alert', Boolean(sum.securityActive));
        else if (['lights', 'climate', 'media'].includes(k)) pill.classList.toggle('lit', Boolean(sum[k + 'Active']));
      }
    }
    root.querySelectorAll('[data-group-status]').forEach(slot => {
      const ids = (slot.dataset.gsIds || '').split(',').filter(Boolean);
      const html = this._renderGroupStatusInner(ids, slot.dataset.gsRoom || '');
      if (slot.dataset.gsh === html) return;
      slot.dataset.gsh = html;
      slot.innerHTML = html;
      slot.querySelectorAll('[data-room-off]').forEach(b => b.addEventListener('click', ev => {
        ev.stopPropagation();
        this._haptic('medium');
        b.dataset.roomOff.split(',').filter(Boolean).forEach(eid => this._call(eid.split('.')[0], 'turn_off', { entity_id: eid }));
        this._toast('Room lights turned off');
      }));
      slot.querySelectorAll('[data-room-vac]').forEach(b => b.addEventListener('click', ev => {
        ev.stopPropagation();
        const [ent, seg] = b.dataset.roomVac.split('|');
        this._cleanVacuumRooms(ent, [seg]);
      }));
      slot.querySelectorAll('[data-room-area]').forEach(b => b.addEventListener('click', ev => {
        ev.stopPropagation();
        const [ent, areaId] = b.dataset.roomArea.split('|');
        this._cleanVacuumArea(ent, areaId);
      }));
    });

    const alertsEl = root.querySelector('[data-role="alerts"]');
    if (alertsEl && Array.isArray(this._config.alerts)) {
      const activeAlerts = this._config.alerts.filter(a => { const st = this._hass.states[a.entity]?.state; return a.state_not ? st !== a.state_not : st === a.state; });
      alertsEl.innerHTML = activeAlerts.map((a, i) => `<div class="alert-pill" data-alert-idx="${i}"><ha-icon icon="${a.icon || 'mdi:alert'}" style="--mdc-icon-size:16px;color:${a.color || '#ff453a'};"></ha-icon><span>${this._esc(a.name)}</span></div>`).join('');
      alertsEl.querySelectorAll('.alert-pill').forEach(p => p.addEventListener('click', () => { const a = activeAlerts[Number(p.dataset.alertIdx)]; this._runAction(a.tap_action || { action: 'more-info' }, a.entity); }));
    }

    root.querySelectorAll('[data-tog-auto]').forEach(btn => {
      const on = this._hass.states[btn.dataset.togAuto]?.state === 'on';
      btn.classList.toggle('on', on); btn.closest('.auto-row')?.classList.toggle('on', on);
    });

    for (const sc of Object.values(this._hass.states)) {
      if (!sc.entity_id.startsWith('script.ahgc_dyn_') || sc.state !== 'on') continue;
      const scrTs = this._getSceneTimestamp(sc);
      if (!scrTs) continue;
      const hasNewerScene = Object.values(this._hass.states).some(other =>
        other.entity_id.startsWith('scene.') && this._sameSceneScope(sc, other) && this._getSceneTimestamp(other) > scrTs + 1500
      );
      if (hasNewerScene) this._call('script', 'turn_off', { entity_id: sc.entity_id });
    }

    root.querySelectorAll('.scene-pill[data-scene]').forEach(btn => {
      const sc = this._hass.states[btn.dataset.scene];
      const act = Boolean(sc && this._isSceneActive(sc));
      btn.classList.toggle('active', act);
      const orb = btn.querySelector('.hue-orb');
      if (orb && btn.dataset.scene.startsWith('script.ahgc_dyn_')) orb.classList.toggle('is-running', act);
    });

    const tileMap = this._tileMap();
    root.querySelectorAll('.tile').forEach(el => {
      const tile = tileMap[el.dataset.itemId];
      if (!tile) return;
      el.classList.toggle('cond-hidden', !this._editMode && !this._checkShowWhen(tile));
      const res = this._evalTile(tile);
      el.classList.toggle('is-active', res.active);
      el.classList.toggle('is-alert', Boolean(res.alert));
      if (res.tinted) { el.dataset.tinted = '1'; el.style.setProperty('--tile-tint', res.color); }
      else { delete el.dataset.tinted; el.style.removeProperty('--tile-tint'); }

      if (!el.classList.contains('is-sliding')) {
        const subEl = el.querySelector('[data-role="sub"]');
        if (subEl && subEl.dataset.rawSub !== res.sub) {
          subEl.dataset.rawSub = res.sub;
          subEl.classList.remove('is-marquee');
          subEl.textContent = res.sub;
          if (res.marquee && subEl.scrollWidth > subEl.clientWidth + 4) {
            const dist = subEl.scrollWidth - subEl.clientWidth + 24;
            subEl.classList.add('is-marquee');
            subEl.innerHTML = `<span class="marquee-track" style="--mq-dist:-${dist}px;--mq-dur:${Math.max(6, Math.round(dist / 28))}s;">${this._esc(res.sub)}</span>`;
          }
        }
        const fillEl = el.querySelector('[data-role="fill"]');
        if (fillEl) {
          let fp = res.fillPct;
          if (fp == null && Array.isArray(tile.entities) && tile.entities.some(e => e.startsWith('light.'))) {
            fp = this._getGroupBrightnessInfo(tile.entities).avg;
          }
          fillEl.style.width = fp != null && fp > 0 ? `${fp}%` : '0%';
        }
      }

      const picUrl = res.mediaPic || res.picture || null;
      const isLarge = el.classList.contains('is-large');
      const hasRichWidget = Boolean(el.querySelector('[data-person-map], [data-vac-map], [data-energy-widget], [data-hist-widget], [data-todo-widget], [data-trash-widget], [data-inline-sched]'));
      const useCoverBg = Boolean(picUrl && isLarge && !hasRichWidget && !tile.entity?.startsWith('person.'));
      el.classList.toggle('has-cover-bg', useCoverBg);

      const mBg = el.querySelector('[data-role="media-bg"]');
      if (mBg) {
        if (useCoverBg) {
          const mpKey = `${picUrl}|${res.sub}`;
          if (mBg.dataset.mp !== mpKey) { mBg.dataset.mp = mpKey; mBg.style.backgroundImage = `url("${picUrl}")`; }
          mBg.classList.add('show');
        } else {
          delete mBg.dataset.mp;
          mBg.style.backgroundImage = '';
          mBg.classList.remove('show');
        }
      }
      const isLargeMedia = isLarge && tile.entity?.startsWith('media_player.');
      const eyebrowEl = el.querySelector('[data-role="eyebrow"]');
      const nameEl = el.querySelector('[data-role="name"]');
      const subEl2 = el.querySelector('[data-role="sub"]');
      if (isLargeMedia && res.mediaTitle) {
        if (eyebrowEl) { eyebrowEl.textContent = tile.name; eyebrowEl.classList.add('show'); }
        if (nameEl && nameEl.textContent !== res.mediaTitle) nameEl.textContent = res.mediaTitle;
        if (subEl2 && subEl2.textContent !== res.mediaArtist) subEl2.textContent = res.mediaArtist;
      } else {
        if (eyebrowEl) eyebrowEl.classList.remove('show');
        if (nameEl && nameEl.textContent !== tile.name) nameEl.textContent = tile.name;
      }

      const bigProg = el.querySelector('[data-role="mp-tile-prog"]');
      const mProg = el.querySelector('[data-role="media-prog"]');
      if (bigProg) {
        if (res.mediaProg != null) { bigProg.classList.add('show'); bigProg.firstElementChild.style.width = `${res.mediaProg.toFixed(1)}%`; }
        else bigProg.classList.remove('show');
        mProg?.classList.remove('show');
      } else if (mProg) {
        if (res.mediaProg != null) { mProg.classList.add('show'); mProg.firstElementChild.style.width = `${res.mediaProg.toFixed(1)}%`; }
        else mProg.classList.remove('show');
      }

      const ppIco = el.querySelector('[data-q-mp="media_play_pause"] ha-icon');
      if (ppIco && tile.entity?.startsWith('media_player.')) {
        const want = res.mediaPlaying ? 'mdi:pause' : 'mdi:play';
        if (ppIco.getAttribute('icon') !== want) ppIco.setAttribute('icon', want);
      }
      if (tile.entity?.startsWith('media_player.')) {
        const reg = this._hass.entities || {};
        const devId = reg[tile.entity]?.device_id;
        const sibs = devId
          ? Object.keys(this._hass.states || {}).filter(eid => eid.startsWith('media_player.') && reg[eid]?.device_id === devId)
          : [tile.entity];
        const sig = sibs.map(eid => {
          const ms = this._hass.states[eid];
          return `${ms?.state || ''}:${ms?.attributes?.app_name || ''}:${ms?.attributes?.media_title || ''}`;
        }).join('|');
        if (el.dataset.mpSig && el.dataset.mpSig !== sig) {
          this._refreshMediaEntity?.(tile.entity, 'state', 600);
        }
        el.dataset.mpSig = sig;
      }

      const badgeEl = el.querySelector('[data-role="badges"]');
      if (badgeEl) {
        const bHtml = this._getTileBadgesHtml(tile);
        if (badgeEl.dataset.bh !== bHtml) { badgeEl.dataset.bh = bHtml; badgeEl.innerHTML = bHtml; }
      }
      const iconWrap = el.querySelector('[data-role="icon-wrap"]');
      if (iconWrap) {
        const showIconPic = Boolean(picUrl && (!useCoverBg || isLargeMedia));
        iconWrap.classList.toggle('is-art', showIconPic && !tile.entity?.startsWith('person.'));
        if (showIconPic) {
          iconWrap.style.background = 'transparent';
          if (iconWrap.dataset.mode !== 'pic' || iconWrap.dataset.pic !== picUrl) {
            iconWrap.dataset.mode = 'pic'; iconWrap.dataset.pic = picUrl;
            iconWrap.innerHTML = `<img src="${picUrl}" alt="">`;
          }
        } else {
          const bg = useCoverBg ? 'rgba(0,0,0,0.45)' : ((res.active || res.alert) ? res.color : 'rgba(128,128,128,0.24)');
          const fg = (useCoverBg || res.active || res.alert) ? '#fff' : 'currentColor';
          if (iconWrap.style.background !== bg) iconWrap.style.background = bg;
          const stateObj = !tile.icon && tile.entity ? this._hass.states[tile.entity] : null;
          if (stateObj && window.customElements?.get('ha-state-icon')) {
            if (iconWrap.dataset.mode !== 'state-icon') {
              iconWrap.dataset.mode = 'state-icon'; delete iconWrap.dataset.pic;
              iconWrap.innerHTML = '<ha-state-icon style="--mdc-icon-size:20px;"></ha-state-icon>';
            }
            const stateIcon = iconWrap.firstElementChild;
            stateIcon.hass = this._hass;
            stateIcon.stateObj = stateObj;
            stateIcon.style.color = fg;
          } else {
            if (iconWrap.dataset.mode !== 'ha-icon') {
              iconWrap.dataset.mode = 'ha-icon'; delete iconWrap.dataset.pic;
              iconWrap.innerHTML = '<ha-icon style="--mdc-icon-size:20px;"></ha-icon>';
            }
            const hi = iconWrap.firstElementChild;
            if (hi.getAttribute('icon') !== res.icon) hi.setAttribute('icon', res.icon);
            hi.style.color = fg;
          }
        }
      }

      const enBox = el.querySelector('[data-energy-widget]');
      if (enBox) this._patchEnergyFlowSvg(enBox, tile);

      const hBox = el.querySelector('[data-hist-widget]');
      if (hBox) this._renderHistoryGraph(hBox, tile.series || (tile.entity ? [{ entity: tile.entity }] : []), tile.hours_to_show || 12);

      const tdBox = el.querySelector('[data-todo-widget]');
      if (tdBox) this._mountTodoWidget(tdBox, tile, false);

      const trBox = el.querySelector('[data-trash-widget]');
      if (trBox && !trBox.dataset.loaded && Array.isArray(tile.calendars)) {
        trBox.dataset.loaded = '1';
        this._fetchTrashCalendars(tile.calendars).then(evs => {
          if (!trBox.isConnected) return;
          trBox.innerHTML = evs.length ? evs.slice(0, 3).map(e => `<div class="trash-row"><span>${this._esc(e.summary)}</span><b>${e.days === 0 ? 'Today' : (e.days === 1 ? 'Tomorrow' : `${this._t('in {days} days', { days: e.days })}`)}</b></div>`).join('') : '<span class="sub-lbl">No events in the next 14 days</span>';
        });
      }

      const appBox = el.querySelector('[data-app-widget]');
      if (appBox) {
        const pct = tile.progress_entity ? Number(this._hass.states[tile.progress_entity]?.state || 0) : 0;
        const rem = tile.remaining_entity ? this._hass.states[tile.remaining_entity]?.state : null;
        const timeStr = rem && !['unknown', 'unavailable', 'off'].includes(rem) ? (rem.includes('T') ? new Date(rem).toLocaleTimeString(this._i18nLocale, { hour: '2-digit', minute: '2-digit' }) : rem) : '';
        appBox.innerHTML = `${timeStr ? `<div class="sub-lbl">${this._t('Done: {value}', { value: this._esc(timeStr) })}</div>` : ''}${pct > 0 ? `<div class="app-bar"><div class="app-bar-fill" style="width:${Math.min(100, pct)}%"></div></div>` : ''}`;
      }

      const briSl = el.querySelector('[data-inline-bri]');
      if (briSl && document.activeElement !== briSl) { const s = this._hass.states[briSl.dataset.inlineBri]; briSl.value = s?.state === 'on' ? Math.round(((s.attributes.brightness ?? 255) / 255) * 100) : 0; }
      const gBriSl = el.querySelector('[data-inline-group-bri]');
      if (gBriSl && Array.isArray(tile.entities) && document.activeElement !== gBriSl) {
        gBriSl.value = this._getGroupBrightnessInfo(tile.entities).avg;
      }
      const volSl = el.querySelector('[data-inline-vol]');
      if (volSl && document.activeElement !== volSl) {
        const vPct = Math.round((this._hass.states[volSl.dataset.inlineVol]?.attributes?.volume_level ?? 0) * 100);
        volSl.value = vPct;
        volSl.style.setProperty('--val', `${vPct}%`);
      }
      el.querySelectorAll('[data-q-toggle]').forEach(c => c.classList.toggle('on', this._hass.states[c.dataset.qToggle]?.state === 'on'));

      const schedEl = el.querySelector('[data-inline-sched]');
      if (schedEl) this._mountScheduler(schedEl, schedEl.dataset.inlineSched, true);
      const custEl = el.querySelector('[data-custom-body]');
      if (custEl) custEl.textContent = this._evalTemplate(tile.custom_body || '', tile);
      const attrBox = el.querySelector('[data-attr-list]');
      if (attrBox && tile.entity) {
        const attrs = this._hass.states[tile.entity]?.attributes || {};
        attrBox.innerHTML = (tile.display_attributes || []).map(k => `<div class="attr-row"><span>${this._esc(k)}</span><b>${this._esc(attrs[k] ?? '–')}</b></div>`).join('');
      }
      const grpSens = el.querySelector('[data-group-sensors]');
      if (grpSens && Array.isArray(tile.entities)) {
        grpSens.innerHTML = tile.entities.slice(0, 6).map(eid => {
          const s = this._hass.states[eid];
          const nm = s?.attributes?.friendly_name || eid.split('.')[1];
          const u = s?.attributes?.unit_of_measurement || '';
          const num = Number(s?.state);
          const isPct = u === '%' && !Number.isNaN(num);
          const pct = isPct ? Math.max(0, Math.min(100, Math.round(num))) : 0;
          return `<div class="attr-row" style="flex-direction:column;align-items:stretch;gap:3px;">
            <div style="display:flex;justify-content:space-between;gap:6px;"><span>${this._esc(nm)}</span><b>${this._esc(this._formatState(s) || '–')}</b></div>
            ${isPct ? `<div class="app-bar" style="margin-top:0;"><div class="app-bar-fill" style="width:${pct}%"></div></div>` : ''}
          </div>`;
        }).join('');
      }
      const pMap = el.querySelector('[data-person-map]');
      if (pMap) {
        const mh = this._userPrefs?.mapHours?.[pMap.dataset.personMap] ?? tile.hours_to_show ?? 0;
        this._mountHaMap(pMap, pMap.dataset.personMap, false, mh);
      }

      const vMap = el.querySelector('[data-vac-map]');
      if (vMap) {
        const camId = vMap.dataset.vacMap || (tile.entity?.startsWith('vacuum.') ? this._getVacuumMapCamera(tile) : '');
        if (camId) {
          vMap.dataset.vacMap = camId;
          const pic = this._hass.states[camId]?.attributes?.entity_picture;
          if (pic && vMap.dataset.pic !== pic) {
            vMap.dataset.pic = pic;
            let img = vMap.querySelector('img');
            if (!img) {
              img = document.createElement('img');
              img.alt = 'Map';
              img.src = pic;
              vMap.innerHTML = '';
              vMap.appendChild(img);
            } else {
              this._swapImgSmooth(img, pic);
            }
          }
        }
      }
      const wEx = el.querySelector('[data-weather-extra]');
      if (wEx) {
        const s = this._hass.states[wEx.dataset.weatherExtra];
        if (s) wEx.innerHTML = `<span>💧 ${s.attributes.humidity ?? '–'}%</span><span>💨 ${s.attributes.wind_speed ?? '–'} km/h</span><span>🌡 ${s.attributes.pressure ?? '–'} hPa</span>`;
      }
    });
  },

  _openHeaderMenu(kind, anchor) {
    this.shadowRoot.querySelector('.hdr-menu-backdrop')?.remove();
    const r = anchor.getBoundingClientRect();
    const bg = document.createElement('div');
    bg.className = 'hdr-menu-backdrop';
    const right = Math.max(10, window.innerWidth - r.right);
    const top = Math.min(window.innerHeight - 280, r.bottom + 8);

    const itemsHtml = kind === 'plus' ? `
      <button class="ctx-item" data-hm="tile">＋ Add tile</button>
      <button class="ctx-item" data-hm="scene">✨ Create scene</button>
      <button class="ctx-item" data-hm="auto">⚡ Create automation</button>
      <button class="ctx-item" data-hm="notify">🔔 Create notification</button>
      <button class="ctx-item" data-hm="intercom">📢 Intercom / Announcement</button>
    ` : `
      <button class="ctx-item" data-hm="edit">✎ Edit view</button>
      <button class="ctx-item" data-hm="kiosk">${this._prefs.kiosk ? '☰ Show HA bar' : '⛶ Fullscreen / Kiosk'}</button>
      <button class="ctx-item" data-hm="pack">⊞ Tidy grid</button>
      <button class="ctx-item" data-hm="undo">↶ Undo</button>
      <div class="hdr-menu-sec">Rooms</div>
      ${this._getEffectiveTabs().filter(t => !(this._prefs.hiddenTabs || []).includes(t.id)).slice(0, 10).map(t =>
      `<button class="ctx-item" data-hm-tab="${this._esc(t.id)}">${this._activeTab === t.id && !this._activeCat ? '✓ ' : ''}${this._esc(t.name)}</button>`
    ).join('')}
    `;

    bg.innerHTML = `<div class="hdr-menu theme-${this._prefs.theme}" style="top:${top}px;right:${right}px;">${itemsHtml}</div>`;
    bg.addEventListener('click', e => { if (e.target === bg) bg.remove(); });
    bg.querySelectorAll('[data-hm]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.hm; bg.remove();
      if (act === 'tile') this._openTileEditor(null);
      else if (act === 'scene') this._openSceneModal(null);
      else if (act === 'auto') this._openAutomationModal(null);
      else if (act === 'notify') this._openNotifyModal('');
      else if (act === 'intercom') this._openIntercomModal();
      else if (act === 'edit') { this._editMode = true; this._activeCat = null; this._render(); }
      else if (act === 'kiosk') { this._haptic('light'); this._toggleKioskMode(); }
      else if (act === 'pack') this._autoPackGrid();
      else if (act === 'undo') this._undoLastEdit();
    }));
    bg.querySelectorAll('[data-hm-tab]').forEach(b => b.addEventListener('click', () => {
      bg.remove(); this._activeCat = null; this._activeTab = b.dataset.hmTab; this._setHashForTab(this._activeTab); this._render();
    }));
    this.shadowRoot.appendChild(bg);
  }
});

if (!customElements.get('apple-home-grid-card')) {
  customElements.define('apple-home-grid-card', AppleHomeGridCard);
}