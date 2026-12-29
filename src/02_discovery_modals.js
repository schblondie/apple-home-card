Object.assign(AppleHomeGridCard.prototype, {
  _isUuidLike(str) {
    const s = String(str || '').trim();
    if (!s) return true;
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
      || /^[0-9a-f]{24,}$/i.test(s)
      || /^[0-9a-f]{2}([:_-][0-9a-f]{2}){5}$/i.test(s);
  },

  _autoDiscoverFromHA() {
    if (!this._hass) return;
    const areas = this._hass.areas || {}, regEnts = this._hass.entities || {}, devices = this._hass.devices || {};
    const existing = new Set(this._allTiles().flatMap(t => [t.entity, ...(t.entities || [])].filter(Boolean)));
    const allowed = ['light', 'climate', 'cover', 'lock', 'media_player', 'vacuum', 'fan', 'lawn_mower'];
    let addedTiles = 0, addedTabs = 0;

    for (const [eid, st] of Object.entries(this._hass.states)) {
      if (!allowed.includes(eid.split('.')[0]) || existing.has(eid)) continue;
      const re = regEnts[eid];
      if (re?.disabled_by || re?.hidden_by) continue;
      const fn = st.attributes?.friendly_name || '';
      const slug = eid.split('.')[1] || '';
      if (this._isUuidLike(fn || slug) || this._isUuidLike(slug)) continue;

      const dev = re?.device_id ? devices[re.device_id] : null;
      const areaId = re?.area_id || dev?.area_id;
      if (!areaId) continue;
      const areaName = areaId && areas[areaId]?.name ? areas[areaId].name : null;

      let tabId = null;
      if (areaId && areaName) {
        tabId = `area_${areaId}`;
        if (!this._prefs.tabs.some(t => t.id === tabId)) {
          this._prefs.tabs.push({ id: tabId, name: areaName });
          this._prefs.tabItems[tabId] = [];
          addedTabs++;
        }
      }
      const tid = `auto_${eid.replace(/[^a-zA-Z0-9_]/g, '_')}`;
      this._prefs.customTiles[tid] = { id: tid, name: fn || slug, entity: eid, room: areaName || undefined };
      if (!this._prefs.tabItems.all.includes(tid)) this._prefs.tabItems.all.push(tid);
      if (tabId && !this._prefs.tabItems[tabId].includes(tid)) this._prefs.tabItems[tabId].push(tid);
      addedTiles++;
    }
    this._savePrefs();
    this._render();
    this._toast(this._t('Auto-import: +{tiles} devices, +{tabs} rooms', { tiles: addedTiles, tabs: addedTabs }));
  },

  _getAreaName(tile) {
    if (tile.room || tile.area) return tile.room || tile.area;
    const eid = tile.entity || (Array.isArray(tile.entities) ? tile.entities[0] : null);
    if (eid && this._hass) {
      const re = this._hass.entities?.[eid], dev = re?.device_id ? this._hass.devices?.[re.device_id] : null;
      const areaId = re?.area_id || dev?.area_id;
      if (areaId && this._hass.areas?.[areaId]?.name) return this._hass.areas[areaId].name;
    }
    const m = String(tile.name || '').match(/^(.+?)\s+(Licht|Klima|TV|Thermostat|Schalter)$/i);
    if (m) return m[1];
    if (tile.tab) {
      const tb = this._prefs.tabs.find(t => t.id === tile.tab);
      if (tb) return tb.name;
    }
    return 'Other';
  },

  _tileCategory(tile) {
    const eid = tile.entity || '', dom = eid.split('.')[0];
    const dc = this._hass?.states?.[eid]?.attributes?.device_class || '';
    if (Array.isArray(tile.entities) && tile.entities.length) {
      if (tile.entities.some(e => e.startsWith('light.') || /licht|lamp|terrasse/i.test(e))) return 'lights';
    }
    if (dom === 'light' || (dom === 'switch' && /licht|lamp|obergeschoss|keller/i.test(eid + ' ' + tile.name))) return 'lights';
    if (dom === 'climate' || dom === 'fan' || (dom === 'sensor' && (['temperature', 'humidity'].includes(dc) || /temp|hum|feucht/i.test(eid)))) return 'climate';
    if (['lock', 'cover', 'alarm_control_panel', 'binary_sensor'].includes(dom) || /tor|tür|tur|garage|sicher/i.test(eid + ' ' + tile.name)) return 'security';
    if (['media_player', 'remote'].includes(dom)) return 'media';
    return 'other';
  },

  _getCategoryTiles(catKey = null) {
    const tiles = this._allTiles();
    if (!this._hass) return catKey ? tiles.filter(t => this._tileCategory(t) === catKey) : tiles;

    const covered = new Set(tiles.flatMap(t => [t.entity, ...(t.entities || [])].filter(Boolean)));
    if (!this._liveDeviceTileMap) this._liveDeviceTileMap = {};
    const reg = this._hass.entities || {};
    const extra = [];
    const climateDevicesWithTemperature = new Set();
    const redundantTemperatureSensors = new Set();

    for (const [eid, re] of Object.entries(reg)) {
      if (!eid.startsWith('climate.') || !re?.device_id || re.disabled_by || re.hidden_by) continue;
      const currentTemp = this._hass.states[eid]?.attributes?.current_temperature;
      if (currentTemp !== undefined && currentTemp !== null && currentTemp !== '' && Number.isFinite(Number(currentTemp))) {
        climateDevicesWithTemperature.add(re.device_id);
      }
    }
    for (const [eid, re] of Object.entries(reg)) {
      const state = this._hass.states[eid];
      const deviceClass = state?.attributes?.device_class || re?.original_device_class || re?.device_class;
      if (eid.startsWith('sensor.') && deviceClass === 'temperature' && re?.device_id && climateDevicesWithTemperature.has(re.device_id)) {
        redundantTemperatureSensors.add(eid);
      }
    }

    for (const [eid, st] of Object.entries(this._hass.states)) {
      if (covered.has(eid)) continue;
      const re = reg[eid];
      if (re?.disabled_by || re?.hidden_by) continue;
      if (!this._getEntityAreaId(eid)) continue;
      const dom = eid.split('.')[0];
      const dc = st.attributes?.device_class || '';
      const isLight = dom === 'light';
      const isClimate = dom === 'climate' || dom === 'fan' || (dom === 'sensor' && ['temperature', 'humidity'].includes(dc));
      const isMedia = dom === 'media_player' || dom === 'remote';
      if (!isClimate && !isMedia && !isLight) continue;
      if (redundantTemperatureSensors.has(eid)) continue;

      const tid = `cat_${eid.replace(/[^a-zA-Z0-9_]/g, '_')}`;
      if (this._prefs.customTiles?.[tid]?._deleted) continue;
      const tile = {
        id: tid,
        name: st.attributes?.friendly_name || eid.split('.')[1],
        entity: eid
      };
      this._liveDeviceTileMap[tid] = tile;
      covered.add(eid);
      extra.push(tile);
    }

    const combined = [...tiles, ...extra];
    const categoryTiles = catKey === 'climate'
      ? combined.filter(t => !redundantTemperatureSensors.has(t.entity))
      : combined;
    return catKey ? categoryTiles.filter(t => this._tileCategory(t) === catKey) : combined;
  },

  _isEntityHiddenInHA(eid) {
    if (!eid || !this._hass) return false;
    const re = this._hass.entities?.[eid];
    return Boolean(re?.disabled_by || re?.hidden_by);
  },

  _isCatTileHidden(tile) {
    if (!tile) return true;
    if (this._isTileHidden(tile.id)) return true;
    if (tile.entity && !Array.isArray(tile.entities) && this._isEntityHiddenInHA(tile.entity)) return true;
    const areaId = this._getTileAreaId(tile);
    if (areaId) {
      const areaTab = `area_${areaId}`;
      const tabHidden = this._prefs.hiddenByTab?.[areaTab] || [];
      const tabRemoved = this._prefs.removedByTab?.[areaTab] || [];
      const slug = tile.entity ? tile.entity.replace(/[^a-zA-Z0-9_]/g, '_') : null;
      const candIds = [tile.id, ...(slug ? [`main_${slug}`, `auto_${slug}`] : [])];
      if (candIds.some(cid => tabHidden.includes(cid) || tabRemoved.includes(cid))) return true;
    }
    return false;
  },

  _getCategorySummary() {
    const tiles = this._getCategoryTiles();
    const seenLights = new Set(), seenClimate = new Set(), seenSec = new Set(), seenMedia = new Set();
    let lightsOn = 0, heating = 0, temps = [], secOpen = 0, mediaOn = 0;
    for (const t of tiles) {
      if (this._isCatTileHidden(t) || !this._getTileAreaId(t)) continue;
      const cat = this._tileCategory(t), ev = this._evalTile(t);
      const key = t.entity || t.id;
      if (cat === 'lights') {
        const list = Array.isArray(t.entities) ? t.entities : (t.entity ? [t.entity] : []);
        for (const eid of list) {
          if (seenLights.has(eid) || this._isEntityHiddenInHA(eid)) continue;
          seenLights.add(eid);
          if (this._hass?.states[eid]?.state === 'on') lightsOn++;
        }
      } else if (cat === 'climate') {
        if (seenClimate.has(key)) continue;
        seenClimate.add(key);
        const cur = Number(this._hass?.states[t.entity]?.attributes?.current_temperature);
        if (!Number.isNaN(cur)) temps.push(cur);
        if (t.entity?.startsWith('climate.') && ev.active) heating++;
      } else if (cat === 'security') {
        if (seenSec.has(key)) continue;
        seenSec.add(key);
        if (ev.active) secOpen++;
      } else if (cat === 'media') {
        if (seenMedia.has(key)) continue;
        seenMedia.add(key);
        if (ev.active) mediaOn++;
      }
    }
    const tempStr = temps.length ? (Math.min(...temps) === Math.max(...temps) ? `${Math.min(...temps).toFixed(1)}°` : `${Math.min(...temps).toFixed(0)}–${Math.max(...temps).toFixed(0)}°`) : '–';
    const states = this._hass ? Object.values(this._hass.states) : [];
    const autos = states.filter(s => s.entity_id.startsWith('automation.') && !this._isEntityHiddenInHA(s.entity_id) && !this._isNotificationAutomation(s));
    const cams = states.filter(s => s.entity_id.startsWith('camera.') && !this._isEntityHiddenInHA(s.entity_id) && !this._isTileHidden(s.entity_id));
    const myNotifies = this._getNotificationAutomations(false).length + this._getProxyNotifyRules(false).length;
    return {
      lights: lightsOn > 0 ? this._t('{value} on', { value: lightsOn }) : 'All off', lightsActive: lightsOn > 0,
      climate: heating > 0 ? this._t('{temp} \u00B7 {count} heating', { temp: tempStr, count: heating }) : tempStr, climateActive: heating > 0,
      security: secOpen > 0 ? this._t('{value} open', { value: secOpen }) : 'Secure', securityActive: secOpen > 0,
      media: mediaOn > 0 ? this._t('{value} active', { value: mediaOn }) : 'Off', mediaActive: mediaOn > 0,
      cameras: `${cams.length}`, logbook: '24h',
      automations: `${autos.filter(a => a.state === 'on').length}/${autos.length}`,
      notifications: `${myNotifies}`
    };
  },

  _allLightsOff() {
    const targets = new Set();
    for (const t of this._getCategoryTiles('lights')) {
      if (this._isCatTileHidden(t) || !this._getTileAreaId(t)) continue;
      (Array.isArray(t.entities) ? t.entities : (t.entity ? [t.entity] : [])).forEach(eid => {
        if (!this._isEntityHiddenInHA(eid) && this._hass?.states[eid]?.state === 'on') targets.add(eid);
      });
    }
    targets.forEach(eid => this._call(eid.split('.')[0], 'turn_off', { entity_id: eid }));
    this._toast('All lights turned off');
  },

  async _fetchLogbook(entityId = null) {
    if (!this._hass) return [];
    const key = entityId || '__all__', cached = this._logCache[key];
    if (cached && Date.now() - cached.ts < 30000) return cached.items;
    const start = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    try {
      const data = await this._hass.callApi('GET', entityId ? `logbook/${start}?entity=${encodeURIComponent(entityId)}` : `logbook/${start}`);
      const items = Array.isArray(data) ? data.reverse().slice(0, 60) : [];
      this._logCache[key] = { ts: Date.now(), items };
      return items;
    } catch { return []; }
  },

  _buildSections(itemIds) {
    const sections = [{ dividerId: null, title: null, items: [] }];
    for (const id of itemIds) {
      if (this._prefs.dividers[id]) sections.push({ dividerId: id, title: this._prefs.dividers[id].title, items: [] });
      else sections[sections.length - 1].items.push(id);
    }
    return sections;
  },

  _buildRoomGroupedSections(catKey) {
    const groups = new Map();
    for (const tile of this._getCategoryTiles(catKey)) {
      if (this._isCatTileHidden(tile) && !(this._editMode && this._hass?.user?.is_admin)) continue;
      if (!this._getTileAreaId(tile)) continue;
      const room = this._getAreaName(tile);
      if (!groups.has(room)) groups.set(room, []);
      groups.get(room).push(tile.id);
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([room, items]) => ({ dividerId: null, roomTitle: room, items }));
  },

  _getAreaTabDisplayItems(tabId, itemIds, tileMap) {
    this._generatedRoomGroups = {};
    if (!tabId?.startsWith('area_')) return itemIds;

    const areaId = tabId.slice(5);
    const areaKey = areaId.replace(/[^a-zA-Z0-9_]/g, '_');
    const result = [];
    let sectionIndex = 0, groupIndex = 0, sectionItems = [];

    const flushSection = () => {
      const autoLights = new Set(sectionItems.filter(id => {
        const tile = tileMap[id];
        return (id.startsWith('auto_') || id.startsWith('main_'))
          && tile?.entity?.startsWith('light.')
          && this._getTileAreaId(tile) === areaId
          && !this._isTileHidden(id, tabId)
          && !tile.pin && !tile.confirm && !tile.widget_type;
      }));
      if (autoLights.size > 1) {
        const entities = [...autoLights].map(id => tileMap[id].entity);
        const groupId = `room_group_lights_${areaKey}_${sectionIndex}_${groupIndex++}`;
        const savedGroup = this._prefs.customTiles?.[groupId];
        if (savedGroup?._deleted) {
          result.push(...sectionItems);
          sectionItems = [];
          return;
        }
        this._generatedRoomGroups[groupId] = [...autoLights];
        const finalEntities = Array.isArray(savedGroup?.entities) && savedGroup.entities.length ? savedGroup.entities : entities;
        tileMap[groupId] = {
          id: groupId,
          name: 'Lights',
          entity: finalEntities[0],
          entities: finalEntities,
          icon: 'mdi:lightbulb-group',
          room: this._hass?.areas?.[areaId]?.name || undefined,
          ...(savedGroup || {}),
          id: groupId,
          entities: finalEntities,
          entity: savedGroup?.entity || finalEntities[0],
          _autoGroup: true
        };
        if (!this._liveDeviceTileMap) this._liveDeviceTileMap = {};
        this._liveDeviceTileMap[groupId] = tileMap[groupId];
        let inserted = false;
        for (const id of sectionItems) {
          if (autoLights.has(id)) {
            if (!inserted) result.push(groupId);
            inserted = true;
          } else result.push(id);
        }
      } else {
        result.push(...sectionItems);
      }
      sectionItems = [];
    };

    for (const id of itemIds) {
      if (this._prefs.dividers[id]) {
        flushSection();
        result.push(id);
        sectionIndex++;
      } else sectionItems.push(id);
    }
    flushSection();
    return result;
  },

  _swapImgSmooth(img, url) {
    if (!img || !url || img.dataset.loadingUrl === url) return;
    img.dataset.loadingUrl = url;
    const pre = new Image();
    pre.onload = () => {
      if (img.isConnected && img.dataset.loadingUrl === url) img.src = url;
    };
    pre.src = url;
  },

  _refreshCameras() {
    this.shadowRoot.querySelectorAll('[data-cam-img]').forEach(img => {
      const base = this._hass?.states[img.dataset.camImg]?.attributes?.entity_picture;
      if (base) this._swapImgSmooth(img, `${base}${base.includes('?') ? '&' : '?'}t=${this._camTick}`);
    });
  },

  _getEntityAreaId(eid) {
    if (!eid || !this._hass) return null;
    const re = this._hass.entities?.[eid];
    if (re?.area_id) return re.area_id;
    const dev = re?.device_id ? this._hass.devices?.[re.device_id] : null;
    return dev?.area_id || null;
  },

  _getTileAreaId(tile) {
    if (!tile || !this._hass) return null;
    const eid = tile.entity || (Array.isArray(tile.entities) ? tile.entities[0] : null);
    const aid = this._getEntityAreaId(eid);
    if (aid) return aid;
    const rName = (tile.room || tile.area || '').toLowerCase();
    if (rName) {
      const hit = Object.values(this._hass.areas || {}).find(a => (a.name || '').toLowerCase() === rName);
      if (hit) return hit.area_id;
    }
    return null;
  },

  _getEffectiveTabs() {
    const base = (this._prefs.tabs || []).map(t => ({
      ...t,
      isDefault: t.id === 'all' || (this._config?.tabs || []).some(ct => ct.id === t.id),
      isArea: t.id.startsWith('area_')
    }));
    const areas = this._hass?.areas || {};
    const existingIds = new Set(base.map(t => t.id));
    const existingNames = new Set(base.map(t => (t.name || '').toLowerCase()));

    for (const [areaId, area] of Object.entries(areas)) {
      const tid = `area_${areaId}`;
      const name = area?.name || areaId;
      if (existingIds.has(tid) || existingNames.has(name.toLowerCase())) continue;
      base.push({ id: tid, name, isArea: true, isDefault: true, areaId });
    }
    return base;
  },

  _getTabItems(tabId) {
    const saved = this._prefs.tabItems?.[tabId] || [];
    const removedSet = new Set(this._prefs.removedByTab?.[tabId] || []);
    if (tabId === 'all') {
      const configuredIds = new Set((this._config.tiles || []).map(tile => tile.id));
      const custom = this._prefs.customTiles || {};
      return saved.filter(id =>
        !removedSet.has(id) && (
          this._prefs.dividers?.[id] ||
          configuredIds.has(id) ||
          (custom[id] && !custom[id]._deleted && !id.startsWith('auto_'))
        )
      );
    }
    const tabMeta = this._getEffectiveTabs().find(t => t.id === tabId);
    const isPeopleTab = /^(people|personen)$/i.test(String(tabId || '').replace(/^area_/, ''))
      || /^(people|personen)$/i.test(String(tabMeta?.name || '').trim());
    if (isPeopleTab) {
      const allTiles = this._allTiles();
      const allIds = new Set(allTiles.map(t => t.id));
      const existingPersonTiles = allTiles.filter(t => t.entity?.startsWith('person.'));
      const covered = new Set(existingPersonTiles.map(t => t.entity));
      if (!this._liveDeviceTileMap) this._liveDeviceTileMap = {};
      const liveIds = existingPersonTiles.map(t => t.id);

      for (const [eid, st] of Object.entries(this._hass?.states || {})) {
        if (!eid.startsWith('person.') || covered.has(eid)) continue;
        const re = this._hass.entities?.[eid];
        if (re?.disabled_by || re?.hidden_by) continue;
        const tid = `main_${eid.replace(/[^a-zA-Z0-9_]/g, '_')}`;
        if (this._prefs.customTiles?.[tid]?._deleted) continue;
        this._liveDeviceTileMap[tid] = {
          id: tid,
          name: st.attributes?.friendly_name || eid.split('.')[1],
          entity: eid
        };
        covered.add(eid);
        liveIds.push(tid);
      }

      const liveSet = new Set(liveIds);
      const kept = saved.filter(id => this._prefs.dividers?.[id] || liveSet.has(id) || allIds.has(id));
      const keptSet = new Set(kept);
      return [...kept, ...liveIds.filter(id => !keptSet.has(id))];
    }

    if (!tabId?.startsWith('area_')) {
      const hasSaved = Boolean(this._prefs.tabItems && Object.prototype.hasOwnProperty.call(this._prefs.tabItems, tabId));
      if (hasSaved) return saved;
      return this._allTiles()
        .filter(t => (Array.isArray(t.tabs) ? t.tabs.includes(tabId) : t.tab === tabId))
        .map(t => t.id);
    }

    const areaId = tabId.slice(5);
    const existingTiles = this._allTiles().filter(t =>
      !removedSet.has(t.id) &&
      (!t.only_tab || t.only_tab === tabId) &&
      this._getTileAreaId(t) === areaId
    );
    const coveredEnts = new Set(existingTiles.flatMap(t => [t.entity, ...(t.entities || [])].filter(Boolean)));

    if (!this._liveDeviceTileMap) this._liveDeviceTileMap = {};
    const liveIds = existingTiles.map(t => t.id);

    for (const eid of Object.keys(this._hass?.states || {})) {
      if (coveredEnts.has(eid) || this._getEntityAreaId(eid) !== areaId) continue;
      if (!this._isDeviceMainEntity(eid)) continue;

      const dt = this._buildMainDeviceTile(eid);
      if (this._prefs.customTiles?.[dt.id]?._deleted || removedSet.has(dt.id)) continue;
      this._liveDeviceTileMap[dt.id] = dt;
      coveredEnts.add(eid);
      liveIds.push(dt.id);
    }

    const liveSet = new Set(liveIds);
    const kept = saved.filter(id => !removedSet.has(id) && (this._prefs.dividers?.[id] || liveSet.has(id)));
    const keptSet = new Set(kept);
    const added = liveIds.filter(id => !keptSet.has(id));
    return [...kept, ...added];
  },

  _isDeviceMainEntity(eid) {
    if (!eid || !this._hass) return false;
    const re = this._hass.entities?.[eid];
    if (!re || !re.device_id || re.disabled_by || re.hidden_by || re.entity_category) return false;
    const dev = this._hass.devices?.[re.device_id];
    const st = this._hass.states?.[eid];
    if (!dev || !st) return false;
    const devName = (dev.name_by_user || dev.name || '').trim().toLowerCase();
    const entName = (st.attributes?.friendly_name || '').trim().toLowerCase();
    if (!devName || this._isUuidLike(devName) || this._isUuidLike(eid.split('.')[1] || '')) return false;
    return Boolean(re.primary || dev.primary_entity === eid || (entName && entName === devName));
  },

  _buildMainDeviceTile(eid) {
    const re = this._hass.entities?.[eid];
    const dev = re?.device_id ? this._hass.devices?.[re.device_id] : null;
    const st = this._hass.states?.[eid];
    const name = dev?.name_by_user || dev?.name || st?.attributes?.friendly_name || eid.split('.')[1];
    const tid = `main_${eid.replace(/[^a-zA-Z0-9_]/g, '_')}`;

    // Geschwister-Sensoren auf demselben Gerät (z.B. Home Connect / ThinQ)
    const dom = eid.split('.')[0];
    let progress_entity, remaining_entity;
    if (re?.device_id && ['sensor', 'binary_sensor', 'switch'].includes(dom)) {
      for (const [oeid, ore] of Object.entries(this._hass.entities || {})) {
        if (ore.device_id !== re.device_id || ore.disabled_by || ore.hidden_by) continue;
        const low = `${oeid} ${this._hass.states?.[oeid]?.attributes?.friendly_name || ''}`.toLowerCase();
        if (!progress_entity && /progress|fortschritt/.test(low)) progress_entity = oeid;
        if (!remaining_entity && /remain|restzeit|endzeit|finish|completion/.test(low)) remaining_entity = oeid;
      }
    }

    const tile = { id: tid, name, entity: eid };
    if (progress_entity || remaining_entity) {
      tile.widget_type = 'appliance';
      if (progress_entity) tile.progress_entity = progress_entity;
      if (remaining_entity) tile.remaining_entity = remaining_entity;
    }
    return tile;
  },

  _slugifyTab(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  },

  _applyHashTab() {
    const raw = decodeURIComponent((window.location.hash || '').replace(/^#/, '')).trim();
    if (!raw) return false;
    const slug = this._slugifyTab(raw);
    const tabs = this._getEffectiveTabs();
    const hit = tabs.find(t =>
      this._slugifyTab(t.name) === slug ||
      this._slugifyTab(t.id) === slug ||
      this._slugifyTab(t.id.replace(/^area_/, '')) === slug
    );
    if (!hit) return false;
    if (this._activeTab !== hit.id || this._activeCat) {
      this._activeCat = null;
      this._activeTab = hit.id;
      return true;
    }
    return false;
  },

  _setHashForTab(tabId) {
    const tab = this._getEffectiveTabs().find(t => t.id === tabId);
    const slug = tab && tab.id !== 'all' ? this._slugifyTab(tab.name) : '';
    const nextUrl = slug ? `${location.pathname}${location.search}#${slug}` : `${location.pathname}${location.search}`;
    if (location.href !== location.origin + nextUrl) {
      history.replaceState(null, '', nextUrl);
    }
  },
});
Object.assign(AppleHomeGridCard.prototype, {
  _getNotifyServices() {
    const svcs = Object.keys(this._hass?.services?.notify || {}).sort();
    return [...svcs.filter(s => s.startsWith('mobile_app_')), ...svcs.filter(s => !s.startsWith('mobile_app_') && s !== 'send_message')];
  },

  _getUserMainDevice() {
    const uid = this._hass?.user?.id || '';
    const uname = (this._hass?.user?.name || '').toLowerCase();
    const mapped = this._config?.user_devices?.[uid] || this._config?.user_devices?.[this._hass?.user?.name] || this._config?.user_devices?.[uname];
    const svcs = this._getNotifyServices();
    if (mapped) return mapped.replace(/^notify\./, '');
    const mobile = svcs.filter(s => s.startsWith('mobile_app_'));
    const byName = mobile.find(s => uname && s.toLowerCase().includes(uname));
    if (byName) return byName;
    const pEnt = this._getUserPersonEntity();
    const trackers = pEnt ? (this._hass?.states[pEnt]?.attributes?.device_trackers || []) : [];
    for (const tr of trackers) {
      const slug = tr.replace(/^device_tracker\./, '');
      const hit = mobile.find(s => s === `mobile_app_${slug}` || s.includes(slug));
      if (hit) return hit;
    }
    return mobile[0] || svcs[0] || 'persistent_notification';
  },

  _getUserPersonEntity() {
    if (!this._hass) return null;
    const uid = this._hass.user?.id;
    return Object.values(this._hass.states).find(s => s.entity_id.startsWith('person.') && s.attributes?.user_id === uid)?.entity_id || null;
  },

  _urgentPayload(title, message, urgent, entityId = '') {
    const data = { title, message, data: {} };
    if (entityId) {
      const link = `${window.location.pathname}#ahgc=${encodeURIComponent(entityId)}`;
      data.data.url = link;          // iOS Companion App
      data.data.clickAction = link;  // Android Companion App
    }
    if (urgent) {
      Object.assign(data.data, {
        push: { 'interruption-level': 'critical', sound: { name: 'default', critical: 1, volume: 1.0 } },
        ttl: 0, priority: 'high', channel: 'alarm_stream', importance: 'high'
      });
    }
    if (!Object.keys(data.data).length) delete data.data;
    return data;
  },

  _isNotificationAutomation(st) {
    if (!st) return false;
    const eid = st.entity_id || '';
    const fn = st.attributes?.friendly_name || '';
    const desc = String(st.attributes?.description || '');
    return eid.includes('ahgc_notify') || fn.startsWith('🔔') || fn.startsWith('🚨') || desc.startsWith('AHGC_NOTIFY:');
  },

  async _assignAutomationCategory(autoId, catName = 'Notifications', icon = 'mdi:bell-ring') {
    if (!this._hass || !autoId) return;
    try {
      const list = await this._hass.callWS({ type: 'config/category_registry/list', scope: 'automation' });
      let cat = (Array.isArray(list) ? list : []).find(c => String(c.name || '').toLowerCase() === catName.toLowerCase());
      if (!cat) {
        cat = await this._hass.callWS({ type: 'config/category_registry/create', scope: 'automation', name: catName, icon });
      }
      if (!cat?.category_id) return;

      for (let i = 0; i < 8; i++) {
        const hit = Object.values(this._hass.states || {}).find(s => s.entity_id.startsWith('automation.') && s.attributes?.id === autoId);
        if (hit) {
          const curCats = this._hass.entities?.[hit.entity_id]?.categories || {};
          await this._hass.callWS({
            type: 'config/entity_registry/update',
            entity_id: hit.entity_id,
            categories: { ...curCats, automation: cat.category_id }
          });
          return;
        }
        await new Promise(r => setTimeout(r, 450));
      }
    } catch { }
  },

  _getNotificationAutomations(includeAll = false) {
    if (!this._hass) return [];
    return Object.values(this._hass.states)
      .filter(s => s.entity_id.startsWith('automation.'))
      .filter(s => {
        const name = s.attributes?.friendly_name || '', eid = s.entity_id;
        if (includeAll) return eid.includes('ahgc_notify') || name.startsWith('🔔') || name.startsWith('🚨');
        return eid.includes(`ahgc_notify_${this._userId.slice(0, 8)}`) || name.includes(`[${this._hass.user?.name || ''}]`) || (this._userPrefs?.notifyIds || []).includes(s.attributes?.id);
      })
      .sort((a, b) => (a.attributes?.friendly_name || a.entity_id).localeCompare(b.attributes?.friendly_name || b.entity_id));
  },

  _getProxyNotifyRules(includeAll = false) {
    const raw = this._hass?.states?.['input_text.ahgc_notify_rules']?.state;
    if (!raw || ['unknown', 'unavailable'].includes(raw)) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? (includeAll ? arr : arr.filter(r => r.uid === this._userId)) : [];
    } catch { return []; }
  },

  async _saveProxyNotifyRule(rule) {
    if (!this._hass?.states?.['input_text.ahgc_notify_rules']) return false;
    const all = this._getProxyNotifyRules(true).filter(r => r.id !== rule.id);
    all.push(rule);
    const json = JSON.stringify(all);
    if (json.length > 255) { this._toast('Proxy storage is full (255 characters)', true); return false; }
    await this._hass.callService('input_text', 'set_value', { entity_id: 'input_text.ahgc_notify_rules', value: json });
    this._toast('Saved through user proxy');
    setTimeout(() => this._render(), 500);
    return true;
  },

  async _deleteProxyNotifyRule(id) {
    if (!this._hass?.states?.['input_text.ahgc_notify_rules']) return;
    const all = this._getProxyNotifyRules(true).filter(r => r.id !== id);
    await this._hass.callService('input_text', 'set_value', { entity_id: 'input_text.ahgc_notify_rules', value: JSON.stringify(all) });
    this._toast('Rule removed');
    setTimeout(() => this._render(), 500);
  },

  async _fetchAutomationConfig(autoId) {
    if (!this._hass || !autoId) return null;
    try { return await this._hass.callApi('GET', `config/automation/config/${autoId}`); } catch { return null; }
  },

  async _saveAutomationConfig(autoId, cfg) {
    if (!this._hass) return false;
    try {
      await this._hass.callApi('POST', `config/automation/config/${autoId}`, cfg);
      if (String(cfg?.description || '').startsWith('AHGC_NOTIFY:')) {
        this._assignAutomationCategory(autoId, this._t('Notifications'), 'mdi:bell-ring');
      }
      this._toast('Saved in Home Assistant');
      setTimeout(() => this._render(), 700);
      return true;
    } catch (e) { this._toast(this._t('Error ({value})', { value: e?.status_code || this._t('Admin permissions required') }), true); return false; }
  },

  async _deleteAutomationConfig(autoId) {
    if (!this._hass || !autoId) return;
    try {
      await this._hass.callApi('DELETE', `config/automation/config/${autoId}`);
      this._toast('Automation deleted');
      setTimeout(() => this._render(), 700);
    } catch (e) { this._toast(this._t('Could not delete ({value})', { value: e?.status_code || this._t('Admin access required') }), true); }
  },

  async _openAutomationModal(existingEntityId = null) {
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
    const st = existingEntityId ? this._hass?.states[existingEntityId] : null;
    const existingId = st?.attributes?.id || null;
    const loaded = existingId ? await this._fetchAutomationConfig(existingId) : null;

    const trig = (loaded?.triggers || loaded?.trigger || [])[0] || { platform: 'state' };
    const conds = loaded?.conditions || loaded?.condition || [];
    const acts = (loaded?.actions || loaded?.action || []).length ? (loaded?.actions || loaded?.action) : [{ action: 'light.turn_on' }];
    const trigType = trig.trigger || trig.platform || 'state';
    const allEntities = this._hass ? Object.keys(this._hass.states).sort() : [];
    const persons = allEntities.filter(e => e.startsWith('person.'));

    const timeCond = conds.find(c => c.condition === 'time');
    const sunCond = conds.find(c => c.condition === 'sun');
    const personCond = conds.find(c => c.condition === 'state' && String(c.entity_id || '').startsWith('person.'));

    const svcOpts = [
      ['light.turn_on', 'Light on'], ['light.turn_off', 'Light off'],
      ['switch.turn_on', 'Switch on'], ['switch.turn_off', 'Switch off'],
      ['climate.set_temperature', 'Set temp'], ['climate.set_hvac_mode', 'Heating mode'],
      ['cover.open_cover', 'Open garage/cover'], ['cover.close_cover', 'Close garage/cover'],
      ['lock.lock', 'Lock door'], ['lock.unlock', 'Unlock door'],
      ['vacuum.start', 'Start vacuum'], ['media_player.turn_off', 'Media off'],
      ['scene.turn_on', 'Activate scene'], ['notify.' + this._getUserMainDevice(), 'Send notification to my primary device']
    ];

    const renderActionRow = (a, idx) => {
      const s = a.action || a.service || 'light.turn_on';
      const tgt = Array.isArray(a.target?.entity_id) ? a.target.entity_id[0] : (a.target?.entity_id || a.data?.entity_id || '');
      const par = a.data?.temperature ?? a.data?.hvac_mode ?? a.data?.message ?? '';
      return `
        <div class="act-item" data-act-row="${idx}">
          <div class="f-row">
            <select class="f-in act-svc" style="flex:1;">${svcOpts.map(([k, l]) => `<option value="${k}" ${s === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <button class="q-btn" data-rm-act="1">✕</button>
          </div>
          <div class="f-row">
            <input class="f-in act-tgt" list="au-ent-dl" value="${this._esc(tgt)}" placeholder="Target entity" style="flex:1.4;">
            <input class="f-in act-par" value="${this._esc(par)}" placeholder="Value / text" style="flex:1;">
          </div>
        </div>`;
    };

    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:490px;">
        <div class="modal-hdr">
          <div class="modal-title">${existingId ? 'Edit automation' : 'New automation'}</div>
          <div style="display:flex;gap:6px;">
            <button class="theme-pill" data-open-ha-ed="1">⚙️ HA Editor</button>
            <button class="modal-close" data-close="1">✕</button>
          </div>
        </div>
        <div class="form-grid">
          <label class="f-lbl">Name<input class="f-in" id="au-alias" value="${this._esc(loaded?.alias || st?.attributes?.friendly_name || 'New automation')}"></label>
          <div class="sub-lbl" style="font-weight:700;">1. IF (trigger)</div>
          <select class="f-in" id="au-ttype">
            <option value="state" ${trigType === 'state' ? 'selected' : ''}>State / attribute changes</option>
            <option value="numeric_state" ${trigType === 'numeric_state' ? 'selected' : ''}>Threshold (above/below)</option>
            <option value="time" ${trigType === 'time' ? 'selected' : ''}>Specific time</option>
            <option value="sun" ${trigType === 'sun' ? 'selected' : ''}>Sunrise / sunset</option>
          </select>
          <div id="au-trig-fields" class="form-grid"></div>
          <div class="sub-lbl" style="font-weight:700;margin-top:4px;">2. AND ONLY IF (optional)</div>
          <div class="f-row">
            <label class="f-lbl" style="flex:1;">From<input type="time" class="f-in" id="au-c-after" value="${this._esc(String(timeCond?.after || '').slice(0, 5))}"></label>
            <label class="f-lbl" style="flex:1;">Until<input type="time" class="f-in" id="au-c-before" value="${this._esc(String(timeCond?.before || '').slice(0, 5))}"></label>
          </div>
          <div class="f-row">
            <select class="f-in" id="au-c-sun" style="flex:1;"><option value="">Sun: Any</option><option value="dark" ${sunCond?.after === 'sunset' ? 'selected' : ''}>After sunset</option><option value="day" ${sunCond?.after === 'sunrise' ? 'selected' : ''}>During the day</option></select>
            <select class="f-in" id="au-c-person" style="flex:1;"><option value="">Presence: Any</option>${persons.map(p => `<option value="${p}|home" ${personCond?.entity_id === p && personCond?.state === 'home' ? 'selected' : ''}>${this._t('{name} Home', { name: p.split('.')[1] })}</option><option value="${p}|not_home" ${personCond?.entity_id === p && personCond?.state === 'not_home' ? 'selected' : ''}>${this._t('{name} Away', { name: p.split('.')[1] })}</option>`).join('')}</select>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:4px;">
            <div class="sub-lbl" style="font-weight:700;">3. THEN (Actions)</div>
            <button class="theme-pill" data-add-act="1">+ Add action</button>
          </div>
          <datalist id="au-ent-dl">${allEntities.map(e => `<option value="${e}">`).join('')}</datalist>
          <div id="au-acts" class="form-grid">${acts.map((a, i) => renderActionRow(a, i)).join('')}</div>
          <div class="btn-row" style="margin-top:10px;">
            <button class="pill-action on" data-save-au="1">Save</button>
            ${existingId ? `<button class="pill-action" style="color:#ff453a;" data-del-au="1">Delete</button>` : ''}
          </div>
        </div>
      </div>`;

    const renderTrigFields = type => {
      const box = modal.querySelector('#au-trig-fields');
      if (type === 'time') box.innerHTML = `<input type="time" class="f-in" id="au-at" value="${this._esc(String(trig.at || '07:00').slice(0, 5))}">`;
      else if (type === 'sun') box.innerHTML = `<div class="f-row"><select class="f-in" id="au-sun-ev" style="flex:1;"><option value="sunset" ${trig.event !== 'sunrise' ? 'selected' : ''}>Sunset</option><option value="sunrise" ${trig.event === 'sunrise' ? 'selected' : ''}>Sunrise</option></select><input class="f-in" id="au-sun-off" style="width:110px;" value="${this._esc(trig.offset || '00:00:00')}"></div>`;
      else if (type === 'numeric_state') box.innerHTML = `<div class="f-row"><input class="f-in" id="au-tent" list="au-ent-dl" value="${this._esc(trig.entity_id || '')}" placeholder="Entity" style="flex:1.5;"><input class="f-in" id="au-tattr" value="${this._esc(trig.attribute || '')}" placeholder="Attribute (opt.)" style="flex:1;"></div><div class="f-row"><input type="number" step="0.1" class="f-in" id="au-above" value="${this._esc(trig.above ?? '')}" placeholder="Above"><input type="number" step="0.1" class="f-in" id="au-below" value="${this._esc(trig.below ?? '')}" placeholder="Below"></div>`;
      else box.innerHTML = `<div class="f-row"><input class="f-in" id="au-tent" list="au-ent-dl" value="${this._esc(trig.entity_id || '')}" placeholder="Entity" style="flex:1.5;"><input class="f-in" id="au-tattr" value="${this._esc(trig.attribute || '')}" placeholder="Attribute (opt.)" style="flex:1;"><input class="f-in" id="au-to" value="${this._esc(trig.to ?? 'on')}" placeholder="Value" style="width:85px;"></div>`;
    };

    const bindRm = () => modal.querySelectorAll('[data-rm-act]').forEach(b => b.onclick = () => { if (modal.querySelectorAll('.act-item').length > 1) b.closest('.act-item').remove(); });
    const tSel = modal.querySelector('#au-ttype');
    renderTrigFields(tSel.value);
    tSel.addEventListener('change', () => renderTrigFields(tSel.value));
    bindRm();
    modal.querySelector('[data-add-act]')?.addEventListener('click', () => { modal.querySelector('#au-acts').insertAdjacentHTML('beforeend', renderActionRow({ action: 'light.turn_on' }, Date.now())); bindRm(); });
    modal.querySelector('[data-open-ha-ed]')?.addEventListener('click', () => { modal.remove(); this._navigate(existingId ? `/config/automation/edit/${existingId}` : '/config/automation/edit/new'); });
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    modal.querySelector('[data-close]')?.addEventListener('click', () => modal.remove());
    modal.querySelector('[data-del-au]')?.addEventListener('click', async () => { await this._deleteAutomationConfig(existingId); modal.remove(); });

    modal.querySelector('[data-save-au]')?.addEventListener('click', async () => {
      const id = existingId || `ahgc_auto_${Date.now()}`, alias = modal.querySelector('#au-alias').value.trim() || 'Automation', tt = tSel.value;
      let triggerObj;
      if (tt === 'time') triggerObj = { platform: 'time', at: (modal.querySelector('#au-at').value || '07:00') + ':00' };
      else if (tt === 'sun') triggerObj = { platform: 'sun', event: modal.querySelector('#au-sun-ev').value, offset: modal.querySelector('#au-sun-off').value || '00:00:00' };
      else if (tt === 'numeric_state') {
        triggerObj = { platform: 'numeric_state', entity_id: modal.querySelector('#au-tent').value.trim() };
        const ta = modal.querySelector('#au-tattr').value.trim(); if (ta) triggerObj.attribute = ta;
        const ab = modal.querySelector('#au-above').value, be = modal.querySelector('#au-below').value;
        if (ab !== '') triggerObj.above = Number(ab);
        if (be !== '') triggerObj.below = Number(be);
      } else {
        triggerObj = { platform: 'state', entity_id: modal.querySelector('#au-tent').value.trim(), to: modal.querySelector('#au-to').value.trim() || 'on' };
        const ta = modal.querySelector('#au-tattr').value.trim(); if (ta) triggerObj.attribute = ta;
      }

      const newConds = [];
      const ca = modal.querySelector('#au-c-after').value, cb = modal.querySelector('#au-c-before').value;
      if (ca || cb) { const tc = { condition: 'time' }; if (ca) tc.after = ca + ':00'; if (cb) tc.before = cb + ':00'; newConds.push(tc); }
      const cs = modal.querySelector('#au-c-sun').value;
      if (cs === 'dark') newConds.push({ condition: 'sun', after: 'sunset', before: 'sunrise' });
      if (cs === 'day') newConds.push({ condition: 'sun', after: 'sunrise', before: 'sunset' });
      const cp = modal.querySelector('#au-c-person').value;
      if (cp) { const [pe, ps] = cp.split('|'); newConds.push({ condition: 'state', entity_id: pe, state: ps }); }

      const newActs = [...modal.querySelectorAll('.act-item')].map(row => {
        const svc = row.querySelector('.act-svc').value, tgt = row.querySelector('.act-tgt').value.trim(), par = row.querySelector('.act-par').value.trim();
        const obj = { action: svc };
        if (svc.startsWith('notify.')) obj.data = { title: alias, message: par || this._t('{name} triggered', { name: alias }) };
        else {
          if (tgt) obj.target = { entity_id: tgt };
          if (svc === 'climate.set_temperature' && par) obj.data = { temperature: Number(par) };
          if (svc === 'climate.set_hvac_mode' && par) obj.data = { hvac_mode: par };
        }
        return obj;
      });
      if (await this._saveAutomationConfig(id, { id, alias, description: loaded?.description || 'Apple Home Grid', mode: 'single', trigger: [triggerObj], condition: newConds, action: newActs })) modal.remove();
    });
    this.shadowRoot.appendChild(modal);
  },

  _getNotifyValueSuggestions(entityId, attr = '') {
    const out = new Set();
    const add = v => {
      if (v === null || v === undefined) return;
      if (Array.isArray(v)) { v.forEach(add); return; }
      if (typeof v === 'object') return;
      const s = String(v).trim();
      if (s && !['unknown', 'unavailable'].includes(s)) out.add(s);
    };
    const st = entityId ? this._hass?.states?.[entityId] : null;
    const a = st?.attributes || {};
    const dom = entityId ? entityId.split('.')[0] : '';

    if (attr) {
      add(a[attr]);
      if (typeof a[attr] === 'boolean') { out.add('true'); out.add('false'); }
      const listMap = {
        hvac_mode: a.hvac_modes,
        hvac_action: ['heating', 'cooling', 'idle', 'off', 'drying', 'fan', 'preheating'],
        preset_mode: a.preset_modes,
        fan_mode: a.fan_modes,
        swing_mode: a.swing_modes,
        source: a.source_list,
        sound_mode: a.sound_mode_list,
        effect: a.effect_list,
        color_mode: a.supported_color_modes,
        activity: a.activity_list,
        repeat: ['off', 'all', 'one']
      };
      add(listMap[attr]);
      if (Array.isArray(a[`${attr}s`])) add(a[`${attr}s`]);
      if (Array.isArray(a[`${attr}_list`])) add(a[`${attr}_list`]);
    } else if (st) {
      add(st.state);
      add(a.options);
      add(a.hvac_modes);
      const domDefaults = {
        light: ['on', 'off'],
        switch: ['on', 'off'],
        input_boolean: ['on', 'off'],
        binary_sensor: ['on', 'off'],
        fan: ['on', 'off'],
        automation: ['on', 'off'],
        cover: ['open', 'closed', 'opening', 'closing'],
        lock: ['locked', 'unlocked', 'open', 'jammed'],
        media_player: ['playing', 'paused', 'idle', 'standby', 'on', 'off'],
        vacuum: ['cleaning', 'docked', 'returning', 'paused', 'idle', 'error'],
        alarm_control_panel: ['disarmed', 'armed_home', 'armed_away', 'armed_night', 'triggered']
      };
      if (dom === 'person' || dom === 'device_tracker') {
        add(['home', 'not_home']);
        Object.values(this._hass?.states || {}).forEach(zs => {
          if (zs.entity_id.startsWith('zone.') && zs.attributes?.friendly_name) add(zs.attributes.friendly_name);
        });
      } else {
        add(domDefaults[dom]);
      }
    }
    if (!out.size) ['on', 'off', 'open', 'closed', 'unlocked', 'locked', 'home', 'not_home'].forEach(v => out.add(v));
    return [...out];
  },

  async _openNotifyModal(prefillEntity = '', existingEntityId = null) {
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
    const st = existingEntityId ? this._hass?.states[existingEntityId] : null;
    const existingId = st?.attributes?.id || null;
    const loaded = existingId ? await this._fetchAutomationConfig(existingId) : null;
    const trig = (loaded?.triggers || loaded?.trigger || [])[0] || {};
    const act = (loaded?.actions || loaded?.action || [])[0] || {};
    const conds = loaded?.conditions || loaded?.condition || [];

    const entityId = prefillEntity || trig.entity_id || '';
    const dom = entityId.split('.')[0];
    const mainSvc = this._getUserMainDevice();
    const userName = this._hass?.user?.name || 'User';
    const userPerson = this._getUserPersonEntity();
    const presCond = conds.find(c => c.condition === 'state' && c.entity_id === userPerson);
    const initPresence = presCond?.state === 'home' ? 'home' : (presCond?.state === 'not_home' ? 'not_home' : 'any');
    const isUrgent = Boolean(act.data?.data?.push?.['interruption-level'] === 'critical' || act.data?.data?.priority === 'high');

    const initOp = trig.below !== undefined ? 'below' : (trig.above !== undefined ? 'above' : (trig.not_to !== undefined ? 'neq' : 'eq'));
    const rawNotTo = Array.isArray(trig.not_to) ? trig.not_to[0] : trig.not_to;
    const initVal = trig.below ?? trig.above ?? rawNotTo ?? trig.to ?? (dom === 'climate' ? '20' : (dom === 'cover' ? 'open' : (dom === 'lock' ? 'unlocked' : 'on')));
    const initAttr = trig.attribute || (dom === 'climate' && !existingId ? 'current_temperature' : '');

    const allEntities = this._hass ? Object.keys(this._hass.states).sort() : [];
    const curAttrs = (entityId && this._hass?.states[entityId]?.attributes) ? Object.keys(this._hass.states[entityId].attributes).sort() : [];
    const friendlyEnt = entityId ? (this._hass?.states[entityId]?.attributes?.friendly_name || entityId) : 'Device';

    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:460px;">
        <div class="modal-hdr">
          <div class="modal-title">🔔 Notification</div>
          <div style="display:flex;gap:6px;">
            ${existingId ? `<button class="theme-pill" data-open-ha-ed="1">⚙️ HA Editor</button>` : ''}
            <button class="modal-close" data-close="1">✕</button>
          </div>
        </div>
        <div class="form-grid">
          <div class="device-pill">📱 ${this._t('Primary device ({user})', { user: this._esc(userName) })}: notify.${this._esc(mainSvc)}</div>
          <label class="f-lbl">Monitor entity
            <input class="f-in" id="nt-ent" list="nt-ent-dl" value="${this._esc(entityId)}" placeholder="e.g. climate.living_room_thermostat">
            <datalist id="nt-ent-dl">${allEntities.map(e => `<option value="${e}">`).join('')}</datalist>
          </label>
          <label class="f-lbl">Monitor attribute (blank = primary state)
            <input class="f-in" id="nt-attr" list="nt-attr-dl" value="${this._esc(initAttr)}" placeholder="e.g. current_temperature, battery_level">
            <datalist id="nt-attr-dl">${curAttrs.map(a => `<option value="${a}">`).join('')}</datalist>
          </label>
          <div class="f-row">
            <label class="f-lbl" style="flex:1;">Condition
              <select class="f-in" id="nt-op">
                <option value="eq" ${initOp === 'eq' ? 'selected' : ''}>Equals (=)</option>
                <option value="neq" ${initOp === 'neq' ? 'selected' : ''}>Is not (!=)</option>
                <option value="below" ${initOp === 'below' ? 'selected' : ''}>Below (&lt;)</option>
                <option value="above" ${initOp === 'above' ? 'selected' : ''}>Above (&gt;)</option>
              </select>
            </label>
            <label class="f-lbl" style="flex:1;">Value
              <input class="f-in" id="nt-val" list="nt-states-dl" value="${this._esc(initVal)}" placeholder="e.g. 20 or open">
              <datalist id="nt-states-dl">${this._getNotifyValueSuggestions(entityId, initAttr).map(v => `<option value="${this._esc(v)}">`).join('')}</datalist>
            </label>
            <label class="f-lbl" style="width:92px;">Duration (s)<input type="number" min="0" class="f-in" id="nt-for" value="${this._esc(trig.for?.seconds ?? 0)}"></label>
          </div>
          <label class="f-lbl">Title<input class="f-in" id="nt-title" value="${this._esc(act.data?.title || friendlyEnt)}"></label>
          <label class="f-lbl">Message<input class="f-in" id="nt-msg" value="${this._esc(act.data?.message || `${friendlyEnt}: ${initAttr || 'Status'} ${initOp === 'below' ? '<' : (initOp === 'above' ? '>' : (initOp === 'neq' ? '!=' : '='))} ${initVal}`)}"></label>
          <label class="ios-row">
            <span style="color:#ff6961;font-weight:600;">🚨 Urgent (bypass silent/Focus)</span>
            <input type="checkbox" class="ios-chk danger" id="nt-urgent" ${isUrgent ? 'checked' : ''}>
          </label>
          ${userPerson ? `
            <div class="f-lbl">${this._t('Presence ({entity})', { entity: this._esc(userPerson) })}
              <div class="seg-ctrl" id="nt-pres" data-val="${initPresence}">
                <button type="button" class="seg-btn ${initPresence === 'any' ? 'active' : ''}" data-p="any">Always</button>
                <button type="button" class="seg-btn ${initPresence === 'home' ? 'active' : ''}" data-p="home">Only when home</button>
                <button type="button" class="seg-btn ${initPresence === 'not_home' ? 'active' : ''}" data-p="not_home">Only when away</button>
              </div>
            </div>` : ''}
          <div class="btn-row" style="margin-top:10px;">
            <button class="pill-action on" data-save-nt="1">Save</button>
            <button class="pill-action" data-test-nt="1">Test</button>
            ${existingId ? `<button class="pill-action" style="color:#ff453a;" data-del-nt="1">Delete</button>` : ''}
          </div>
        </div>
      </div>`;

    const syncNtValSuggestions = () => {
      const entVal = modal.querySelector('#nt-ent')?.value.trim() || '';
      const attrVal = modal.querySelector('#nt-attr')?.value.trim() || '';
      const vdl = modal.querySelector('#nt-states-dl');
      if (vdl) vdl.innerHTML = this._getNotifyValueSuggestions(entVal, attrVal).map(v => `<option value="${this._esc(v)}">`).join('');
    };
    modal.querySelector('#nt-ent')?.addEventListener('change', e => {
      const a = this._hass?.states[e.target.value]?.attributes;
      const dl = modal.querySelector('#nt-attr-dl');
      if (dl) dl.innerHTML = a ? Object.keys(a).sort().map(k => `<option value="${k}">`).join('') : '';
      syncNtValSuggestions();
    });
    modal.querySelector('#nt-attr')?.addEventListener('input', syncNtValSuggestions);
    modal.querySelector('#nt-attr')?.addEventListener('change', syncNtValSuggestions);
    modal.querySelectorAll('#nt-pres .seg-btn').forEach(b => b.addEventListener('click', () => {
      const box = modal.querySelector('#nt-pres');
      box.dataset.val = b.dataset.p;
      box.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('active', x === b));
    }));
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    modal.querySelector('[data-close]')?.addEventListener('click', () => modal.remove());
    modal.querySelector('[data-open-ha-ed]')?.addEventListener('click', () => { modal.remove(); this._navigate(`/config/automation/edit/${existingId}`); });

    modal.querySelector('[data-test-nt]')?.addEventListener('click', () => {
      const ent = modal.querySelector('#nt-ent')?.value.trim() || '';
      const urgent = modal.querySelector('#nt-urgent').checked;
      this._call('notify', mainSvc, this._urgentPayload(modal.querySelector('#nt-title').value || 'Test', modal.querySelector('#nt-msg').value || 'Test', urgent, ent));
      this._toast(this._t('Test{urgent} to notify.{service}', { urgent: urgent ? this._t(' (URGENT)') : '', service: mainSvc }));
    });
    modal.querySelector('[data-del-nt]')?.addEventListener('click', async () => { await this._deleteAutomationConfig(existingId); modal.remove(); });

    modal.querySelector('[data-save-nt]')?.addEventListener('click', async () => {
      const ent = modal.querySelector('#nt-ent').value.trim();
      const attr = modal.querySelector('#nt-attr').value.trim();
      const op = modal.querySelector('#nt-op').value;
      const val = modal.querySelector('#nt-val').value.trim();
      const forSec = Number(modal.querySelector('#nt-for').value || 0);
      const title = modal.querySelector('#nt-title').value.trim() || 'Home';
      const msg = modal.querySelector('#nt-msg').value.trim() || `${ent}: ${val}`;
      const urgent = modal.querySelector('#nt-urgent').checked;
      const pres = modal.querySelector('#nt-pres')?.dataset.val || 'any';
      if (!ent || !val) { this._toast('Entity and value are required', true); return; }

      const id = existingId || `ahgc_notify_${this._userId.slice(0, 8)}_${Date.now()}`;
      if (!Array.isArray(this._userPrefs.notifyIds)) this._userPrefs.notifyIds = [];
      if (!this._userPrefs.notifyIds.includes(id)) this._userPrefs.notifyIds.push(id);
      this._saveUserSettings();

      if (!this._hass?.user?.is_admin && this._hass?.states?.['input_text.ahgc_notify_rules']) {
        if (await this._saveProxyNotifyRule({ id, uid: this._userId, e: ent, a: attr || '', op, to: val, s: mainSvc, t: title, m: msg, u: urgent ? 1 : 0, p: pres })) modal.remove();
        return;
      }

      let triggerObj;
      if (op === 'below' || op === 'above') {
        const num = Number(val);
        if (Number.isNaN(num)) { this._toast('Value must be a number', true); return; }
        triggerObj = { platform: 'numeric_state', entity_id: ent, [op]: num };
      } else if (op === 'neq') {
        triggerObj = { platform: 'state', entity_id: ent, not_to: val };
      } else {
        triggerObj = { platform: 'state', entity_id: ent, to: val };
      }
      if (attr) triggerObj.attribute = attr;
      if (forSec > 0) triggerObj.for = { seconds: forSec };

      const conditions = [];
      if (userPerson && (pres === 'home' || pres === 'not_home')) {
        conditions.push({ condition: 'state', entity_id: userPerson, state: pres });
      }

      const opSym = op === 'below' ? '<' : (op === 'above' ? '>' : (op === 'neq' ? '!=' : '='));
      const prefix = urgent ? '🚨' : '🔔';
      const payload = {
        id,
        alias: `${prefix} [${userName}] ${title} (${attr ? attr + ' ' : ''}${opSym} ${val})`,
        description: `AHGC_NOTIFY:${this._userId}:${ent}`,
        mode: 'single',
        trigger: [triggerObj],
        condition: conditions,
        action: [{ action: `notify.${mainSvc}`, data: this._urgentPayload(title, msg, urgent, ent) }]
      };
      if (await this._saveAutomationConfig(id, payload)) modal.remove();
    });
    this.shadowRoot.appendChild(modal);
  },

  _openIntercomModal() {
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
    const mps = this._hass ? Object.keys(this._hass.states).filter(e => e.startsWith('media_player.')).sort() : [];
    const ttsSvcs = Object.keys(this._hass?.services?.tts || {});
    const ttsEnts = this._hass ? Object.keys(this._hass.states).filter(e => e.startsWith('tts.')).sort() : [];
    const notifySvcs = this._getNotifyServices();

    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:440px;">
        <div class="modal-hdr"><div class="modal-title">📢 Intercom / Announcement</div><button class="modal-close" data-close="1">✕</button></div>
        <div class="form-grid">
          <label class="f-lbl">Message<textarea class="f-in" id="ic-msg" rows="3" placeholder="Dinner is ready!"></textarea></label>
          <label class="f-lbl">Target
            <select class="f-in" id="ic-target">
              <optgroup label="Push notification">
                <option value="notify:__all__">All mobile devices</option>
                ${notifySvcs.map(s => `<option value="notify:${s}">notify.${s}</option>`).join('')}
              </optgroup>
              ${mps.length ? `<optgroup label="Speakers (TTS)">${mps.map(m => `<option value="tts:${m}">${this._esc(this._hass.states[m]?.attributes?.friendly_name || m)}</option>`).join('')}</optgroup>` : ''}
            </select>
          </label>
          <div class="btn-row" style="margin-top:8px;"><button class="pill-action on" data-send-ic="1">Send</button></div>
        </div>
      </div>`;
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    modal.querySelector('[data-close]')?.addEventListener('click', () => modal.remove());
    modal.querySelector('[data-send-ic]')?.addEventListener('click', () => {
      const msg = modal.querySelector('#ic-msg').value.trim(), tgt = modal.querySelector('#ic-target').value;
      if (!msg) return;
      const [kind, id] = tgt.split(':');
      if (kind === 'notify') {
        const targets = id === '__all__' ? notifySvcs.filter(s => s.startsWith('mobile_app_')) : [id];
        (targets.length ? targets : [this._getUserMainDevice()]).forEach(s => this._call('notify', s, { title: `📢 ${this._hass?.user?.name || 'Home'}`, message: msg }));
      } else if (kind === 'tts') {
        if (ttsEnts.length && ttsSvcs.includes('speak')) this._call('tts', 'speak', { media_player_entity_id: id, message: msg }, { entity_id: ttsEnts[0] });
        else if (ttsSvcs.includes('cloud_say')) this._call('tts', 'cloud_say', { entity_id: id, message: msg });
        else if (ttsSvcs.includes('google_translate_say')) this._call('tts', 'google_translate_say', { entity_id: id, message: msg });
        else { this._toast('No TTS service found in Home Assistant', true); return; }
      }
      this._toast('Announcement sent');
      modal.remove();
    });
    this.shadowRoot.appendChild(modal);
  }
});
Object.assign(AppleHomeGridCard.prototype, {
  _openExportImportModal(customObj = null, subtitle = 'Back up layout or import it in another browser:') {
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
    const jsonStr = JSON.stringify(customObj || this._prefs, null, 2);
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:520px;">
        <div class="modal-hdr"><div class="modal-title">Layout Export / Import</div><button class="modal-close" data-close="1">✕</button></div>
        <div class="sub-lbl" style="margin-bottom:8px;">${this._esc(subtitle)}</div>
        <textarea class="edit-area" id="ei-area">${this._esc(jsonStr)}</textarea>
        <div class="btn-row" style="margin-top:10px;">
          <button class="pill-action on" data-copy="1">Copy</button>
          <button class="pill-action" data-dl="1">⬇ File</button>
          ${!customObj ? `<button class="pill-action" data-import="1">⬆ Apply JSON</button>` : ''}
        </div>
      </div>`;
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    modal.querySelector('[data-close]')?.addEventListener('click', () => modal.remove());
    modal.querySelector('[data-copy]')?.addEventListener('click', () => { navigator.clipboard?.writeText(modal.querySelector('#ei-area').value); this._toast('Copied!'); });
    modal.querySelector('[data-dl]')?.addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([modal.querySelector('#ei-area').value], { type: 'application/json' }));
      a.download = `apple-home-layout-${this._profile}.json`;
      a.click();
    });
    modal.querySelector('[data-import]')?.addEventListener('click', () => {
      try {
        const parsed = JSON.parse(modal.querySelector('#ei-area').value);
        if (!parsed || typeof parsed !== 'object') throw new Error();
        this._prefs = { ...this._prefs, ...parsed };
        this._savePrefs();
        modal.remove();
        this._render();
        this._toast('Layout imported!');
      } catch { this._toast('Invalid JSON', true); }
    });
    this.shadowRoot.appendChild(modal);
  },

  async _ensureHaPickers() {
    if (customElements.get('ha-entity-picker')) return true;
    try {
      if (window.loadCardHelpers) {
        const helpers = await window.loadCardHelpers();
        const card = helpers.createCardElement({ type: 'entities', entities: [] });
        if (card?.constructor?.getConfigElement) await card.constructor.getConfigElement();
      }
    } catch { }
    if (!customElements.get('ha-entity-picker')) {
      try { await Promise.race([customElements.whenDefined('ha-entity-picker'), new Promise(r => setTimeout(r, 800))]); } catch { }
    }
    return Boolean(customElements.get('ha-entity-picker'));
  },

  async _mountEntityPicker(host, { value = '', label = 'Entity', domains = null, onChange = null } = {}) {
    if (!host || !this._hass) return;
    host.innerHTML = '';
    const hasNative = await this._ensureHaPickers();
    if (!host.isConnected) return;

    if (hasNative) {
      const picker = document.createElement('ha-entity-picker');
      picker.hass = this._hass;
      picker.value = value || '';
      if (label) picker.label = label;
      if (Array.isArray(domains) && domains.length) picker.includeDomains = domains;
      picker.allowCustomEntity = false;
      picker.addEventListener('value-changed', ev => {
        ev.stopPropagation();
        onChange?.(ev.detail?.value || '');
      });
      host.appendChild(picker);
      return picker;
    }

    const all = Object.keys(this._hass.states)
      .filter(eid => !domains?.length || domains.includes(eid.split('.')[0]))
      .sort();
    host.innerHTML = `
      <input class="f-in" type="search" autocomplete="off" value="${this._esc(value)}" placeholder="${this._esc(this._t('Search {value}…', { value: this._t(label) }))}">
      <div class="wiz-fb-list" style="display:none;"></div>`;
    const inp = host.querySelector('input');
    const list = host.querySelector('.wiz-fb-list');
    const renderList = q => {
      const low = q.trim().toLowerCase();
      const hits = all.filter(eid => {
        const fn = (this._hass.states[eid]?.attributes?.friendly_name || '').toLowerCase();
        return !low || eid.toLowerCase().includes(low) || fn.includes(low);
      }).slice(0, 40);
      list.style.display = hits.length ? 'flex' : 'none';
      list.innerHTML = hits.map(eid => {
        const fn = this._hass.states[eid]?.attributes?.friendly_name || eid;
        return `<button type="button" class="wiz-fb-item" data-pick="${this._esc(eid)}"><span>${this._esc(fn)}</span><small>${this._esc(eid)}</small></button>`;
      }).join('');
      list.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
        inp.value = b.dataset.pick;
        list.style.display = 'none';
        onChange?.(b.dataset.pick);
      }));
    };
    inp.addEventListener('focus', () => renderList(inp.value));
    inp.addEventListener('input', () => { renderList(inp.value); onChange?.(inp.value.trim()); });
    return inp;
  },

  _openAddTileWizard() {
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';

    const types = [
      { id: 'entity', icon: 'mdi:devices', title: 'Device / Entity', sub: 'Light, climate, sensor, TV, vacuum…' },
      { id: 'group', icon: 'mdi:lightbulb-group', title: 'Group', sub: 'Combine multiple lights/switches' },
      { id: 'energy_flow', icon: 'mdi:solar-power', title: 'Energy flow', sub: 'Solar, battery, grid & home (2×2)', size: { c: 2, r: 2 } },
      { id: 'history_graph', icon: 'mdi:chart-line', title: 'History graph', sub: 'Sensor history graph (2×2)', size: { c: 2, r: 2 } },
      { id: 'todo', icon: 'mdi:checkbox-marked-outline', title: 'To-do list', sub: 'Shopping / task list (2×2)', domains: ['todo'], size: { c: 2, r: 2 } },
      { id: 'trash', icon: 'mdi:trash-can-outline', title: 'Waste collection calendar', sub: 'Upcoming collection dates (2×2)', domains: ['calendar'], size: { c: 2, r: 2 } },
      { id: 'appliance', icon: 'mdi:washing-machine', title: 'Appliance', sub: 'Status + time remaining / progress' },
      { id: 'advanced', icon: 'mdi:tune-variant', title: 'Manual / Advanced', sub: 'Templates, navigation, full options' }
    ];

    const domainFilters = [
      { id: '', label: 'All' },
      { id: 'light', label: 'Light' },
      { id: 'climate,fan', label: 'Climate' },
      { id: 'switch,input_boolean', label: 'Switch' },
      { id: 'sensor,binary_sensor', label: 'Sensor' },
      { id: 'media_player,remote', label: 'Media' },
      { id: 'cover,lock,vacuum,camera', label: 'Devices' }
    ];

    const state = {
      step: 1,
      type: null,
      domainFilter: '',
      entity: '',
      entities: [],
      name: '',
      nameTouched: false,
      extra: {}
    };

    const saveNewTile = (tileObj, defaultSize = null) => {
      const targetTab = this._activeTab || 'all';
      tileObj.only_tab = targetTab;
      if (targetTab !== 'all') {
        tileObj.exclude_all = true;
        if (targetTab.startsWith('area_')) {
          if (!tileObj.room) {
            const areaName = this._hass?.areas?.[targetTab.slice(5)]?.name;
            if (areaName) tileObj.room = areaName;
          }
        } else if (!tileObj.tab) {
          tileObj.tab = targetTab;
        }
      }
      this._prefs.customTiles[tileObj.id] = tileObj;
      if (defaultSize) this._prefs.sizes[tileObj.id] = defaultSize;
      if (!Array.isArray(this._prefs.tabItems[targetTab])) this._prefs.tabItems[targetTab] = [];
      if (!this._prefs.tabItems[targetTab].includes(tileObj.id)) this._prefs.tabItems[targetTab].unshift(tileObj.id);
      this._savePrefs();
      modal.remove();
      this._render();
    };

    const renderStep = () => {
      if (state.step === 1) {
        modal.innerHTML = `
          <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:430px;">
            <div class="modal-hdr">
              <div class="modal-title">Add tile</div>
              <button class="modal-close" data-close="1">✕</button>
            </div>
            <div class="sub-lbl" style="margin-bottom:10px;">Step 1/2 · Choose type</div>
            <div class="wiz-grid">
              ${types.map(t => `
                <button type="button" class="wiz-card" data-wiz-type="${t.id}">
                  <div class="wiz-card-ico"><ha-icon icon="${t.icon}" style="--mdc-icon-size:18px;"></ha-icon></div>
                  <div class="wiz-card-ttl">${t.title}</div>
                  <div class="wiz-card-sub">${t.sub}</div>
                </button>`).join('')}
            </div>
          </div>`;
        modal.querySelector('[data-close]')?.addEventListener('click', () => modal.remove());
        modal.querySelectorAll('[data-wiz-type]').forEach(btn => btn.addEventListener('click', () => {
          const id = btn.dataset.wizType;
          if (id === 'advanced') { modal.remove(); this._openTileEditor(null, true); return; }
          state.type = types.find(x => x.id === id);
          state.step = 2;
          state.entity = '';
          state.entities = [];
          state.name = id === 'energy_flow' ? 'Energy' : (id === 'trash' ? 'Waste' : '');
          state.nameTouched = false;
          state.domainFilter = '';
          state.extra = {};
          renderStep();
        }));
        return;
      }

      const tp = state.type;
      const isMulti = tp.id === 'group' || tp.id === 'trash';
      const isEnergy = tp.id === 'energy_flow';
      const isAppliance = tp.id === 'appliance';

      modal.innerHTML = `
        <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:440px;">
          <div class="modal-hdr">
            <div style="display:flex;align-items:center;gap:8px;">
              <button class="modal-close" data-wiz-back="1" title="Back">←</button>
              <div class="modal-title">${this._esc(tp.title)}</div>
            </div>
            <button class="modal-close" data-close="1">✕</button>
          </div>
          <div class="sub-lbl" style="margin-bottom:10px;">${this._t(isEnergy ? 'Step 2/2 · Choose sensors' : (isMulti ? 'Step 2/2 · Choose entities' : 'Step 2/2 · Choose entity'))}</div>
          <div class="form-grid">
            ${tp.id === 'entity' ? `
              <div class="rich-chips">
                ${domainFilters.map(f => `<button type="button" class="mini-chip ${state.domainFilter === f.id ? 'on' : ''}" data-wiz-dom="${f.id}">${f.label}</button>`).join('')}
              </div>` : ''}
            ${isEnergy ? `
              <div data-ep="solar_entity"></div>
              <div data-ep="soc_entity"></div>
              <div data-ep="battery_entity"></div>
              <div data-ep="grid_entity"></div>
              <div data-ep="home_entity"></div>
            ` : `
              <div data-ep="main"></div>
              ${isMulti ? `<div class="wiz-chips" id="wiz-chips"></div>` : ''}
              ${isAppliance ? `<div data-ep="remaining_entity"></div><div data-ep="progress_entity"></div>` : ''}
            `}
            <label class="f-lbl">Name (optional)
              <input class="f-in" id="wiz-name" value="${this._esc(state.name)}" placeholder="Automatic from HA">
            </label>
            <div class="sub-lbl" style="font-size:11px;">You can configure advanced options later using the tile's pencil icon.</div>
            <div class="btn-row" style="margin-top:6px;">
              <button class="pill-action on" data-wiz-save="1">Add</button>
            </div>
          </div>
        </div>`;

      modal.querySelector('[data-close]')?.addEventListener('click', () => modal.remove());
      modal.querySelector('[data-wiz-back]')?.addEventListener('click', () => { state.step = 1; renderStep(); });

      const nameInp = modal.querySelector('#wiz-name');
      nameInp?.addEventListener('input', () => { state.name = nameInp.value; state.nameTouched = Boolean(nameInp.value.trim()); });

      const renderChips = () => {
        const box = modal.querySelector('#wiz-chips');
        if (!box) return;
        box.innerHTML = state.entities.map(eid => {
          const fn = this._hass?.states[eid]?.attributes?.friendly_name || eid;
          return `<span class="wiz-chip">${this._esc(fn)}<button type="button" data-rm-eid="${this._esc(eid)}">✕</button></span>`;
        }).join('');
        box.querySelectorAll('[data-rm-eid]').forEach(b => b.addEventListener('click', () => {
          state.entities = state.entities.filter(x => x !== b.dataset.rmEid);
          renderChips();
        }));
      };

      const mountMainPicker = () => {
        const host = modal.querySelector('[data-ep="main"]');
        if (!host) return;
        const doms = tp.domains || (state.domainFilter ? state.domainFilter.split(',') : null);
        this._mountEntityPicker(host, {
          value: isMulti ? '' : state.entity,
          label: isMulti ? 'Add entity' : 'Search entities',
          domains: doms,
          onChange: val => {
            if (isMulti) {
              if (!val) return;
              if (!state.entities.includes(val)) state.entities.push(val);
              renderChips();
              mountMainPicker();
            } else {
              state.entity = val || '';
              if (val && !state.nameTouched && nameInp) {
                const fn = this._hass?.states[val]?.attributes?.friendly_name || val.split('.')[1];
                state.name = fn;
                nameInp.value = fn;
              }
            }
          }
        });
      };

      modal.querySelectorAll('[data-wiz-dom]').forEach(b => b.addEventListener('click', () => {
        state.domainFilter = b.dataset.wizDom;
        modal.querySelectorAll('[data-wiz-dom]').forEach(x => x.classList.toggle('on', x === b));
        mountMainPicker();
      }));

      if (isEnergy) {
        [
          ['solar_entity', 'Solar power (W)'],
          ['soc_entity', 'Battery level (%)'],
          ['battery_entity', 'Battery power (W, opt.)'],
          ['grid_entity', 'Grid power (W, opt.)'],
          ['home_entity', 'Home consumption (W, opt.)']
        ].forEach(([k, lbl]) => {
          this._mountEntityPicker(modal.querySelector(`[data-ep="${k}"]`), {
            value: state.extra[k] || '',
            label: lbl,
            domains: ['sensor'],
            onChange: v => { state.extra[k] = v; }
          });
        });
      } else {
        mountMainPicker();
        if (isMulti) renderChips();
        if (isAppliance) {
          this._mountEntityPicker(modal.querySelector('[data-ep="remaining_entity"]'), {
            value: state.extra.remaining_entity || '',
            label: 'Time remaining / end time (optional)',
            domains: ['sensor'],
            onChange: v => { state.extra.remaining_entity = v; }
          });
          this._mountEntityPicker(modal.querySelector('[data-ep="progress_entity"]'), {
            value: state.extra.progress_entity || '',
            label: 'Progress % (optional)',
            domains: ['sensor'],
            onChange: v => { state.extra.progress_entity = v; }
          });
        }
      }

      modal.querySelector('[data-wiz-save]')?.addEventListener('click', () => {
        const id = 'tile_' + Date.now();
        const customName = (nameInp?.value || '').trim();
        let tile = null;

        if (isEnergy) {
          if (!state.extra.solar_entity && !state.extra.home_entity) { this._toast('Select at least solar or home', true); return; }
          tile = { id, name: customName || 'Energy', widget_type: 'energy_flow', ...state.extra };
        } else if (tp.id === 'trash') {
          if (!state.entities.length) { this._toast('Select at least one calendar', true); return; }
          tile = { id, name: customName || 'Waste', widget_type: 'trash', calendars: [...state.entities] };
        } else if (tp.id === 'group') {
          if (!state.entities.length) { this._toast('Select at least one entity', true); return; }
          tile = { id, name: customName || 'Group', entity: state.entities[0], entities: [...state.entities] };
        } else {
          if (!state.entity) { this._toast('Please select an entity', true); return; }
          const fn = this._hass?.states[state.entity]?.attributes?.friendly_name || state.entity.split('.')[1];
          tile = { id, name: customName || fn, entity: state.entity };
          if (['history_graph', 'todo', 'appliance'].includes(tp.id)) tile.widget_type = tp.id;
          if (isAppliance) {
            if (state.extra.remaining_entity) tile.remaining_entity = state.extra.remaining_entity;
            if (state.extra.progress_entity) tile.progress_entity = state.extra.progress_entity;
          }
        }
        saveNewTile(tile, tp.size || null);
      });
    };

    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    renderStep();
    this.shadowRoot.appendChild(modal);
  },

  _openTileEditor(tile = null, forceFull = false) {
    if (!tile && !forceFull) { this._openAddTileWizard(); return; }
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
    const isNew = !tile;
    const t = tile ? { ...tile } : { id: 'tile_' + Date.now(), name: 'New tile', entity: '', icon: '', color: '#ff9f0a', content_mode: 'auto', scheduler: false };
    const curSz = this._getTileSize(t), maxCols = this._getGridCols(), maxRows = Number(this._config.max_tile_rows || 12);
    const curAttrs = (t.entity && this._hass?.states[t.entity]?.attributes) ? Object.keys(this._hass.states[t.entity].attributes).sort() : [];

    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:450px;">
        <div class="modal-hdr"><div class="modal-title">${isNew ? 'Add tile' : 'Edit tile'}</div><button class="modal-close" data-close="1">✕</button></div>
        <div class="form-grid">
          <div class="f-row">
            <label class="f-lbl" style="flex:1;">Name<input class="f-in" id="te-name" value="${this._esc(t.name || '')}"></label>
            <label class="f-lbl" style="flex:1;">Room<input class="f-in" id="te-room" value="${this._esc(t.room || '')}" placeholder="Auto from HA"></label>
          </div>
          <div class="f-row">
            <label class="f-lbl" style="flex:1;">${this._t('Width (columns 1–{value})', { value: maxCols })}<input type="number" min="1" max="${maxCols}" class="f-in" id="te-cols" value="${curSz.c}"></label>
            <label class="f-lbl" style="flex:1;">${this._t('Height (rows 1–{value})', { value: maxRows })}<input type="number" min="1" max="${maxRows}" class="f-in" id="te-rows" value="${curSz.r}"></label>
          </div>
          <div class="f-lbl">Entity
            <div data-te-ep="entity"></div>
            <input type="hidden" id="te-entity" value="${this._esc(t.entity || '')}">
          </div>
          <div class="f-row">
            <label class="f-lbl" style="flex:1;">Attribute as value
              <input class="f-in" id="te-attr" list="ha-attr-list" value="${this._esc(t.attribute || '')}" placeholder="optional">
              <datalist id="ha-attr-list">${curAttrs.map(a => `<option value="${a}">`).join('')}</datalist>
            </label>
            <label class="f-lbl" style="width:76px;">Unit<input class="f-in" id="te-unit" value="${this._esc(t.unit || '')}" placeholder="°C"></label>
          </div>
          <div class="f-lbl">Multiple entities (group)
            <div data-te-ep="entities"></div>
            <div class="wiz-chips" id="te-ent-chips" style="margin-top:4px;"></div>
            <input type="hidden" id="te-entities" value="${this._esc(Array.isArray(t.entities) ? t.entities.join(', ') : '')}">
          </div>
          <div class="f-row">
            <div class="f-lbl" style="flex:1;">Icon<div data-te-ip="icon"></div><input type="hidden" id="te-icon" value="${this._esc(t.icon || '')}"></div>
            <label class="f-lbl" style="width:70px;">Color<input type="color" class="f-in" id="te-color" value="${this._esc(t.color || '#ff9f0a')}" style="height:36px;padding:2px;"></label>
          </div>
          <label class="f-lbl">Card content (large tiles)
            <select class="f-in" id="te-mode">
              <option value="auto" ${(t.content_mode || 'auto') === 'auto' ? 'selected' : ''}>Automatic</option>
              <option value="compact" ${t.content_mode === 'compact' ? 'selected' : ''}>Compact</option>
              <option value="controls" ${t.content_mode === 'controls' ? 'selected' : ''}>Controls</option>
              <option value="map" ${t.content_mode === 'map' ? 'selected' : ''}>Map / Camera</option>
              <option value="attributes" ${t.content_mode === 'attributes' ? 'selected' : ''}>Attribute list</option>
              <option value="scheduler" ${t.content_mode === 'scheduler' ? 'selected' : ''}>Curve Scheduler inline</option>
              <option value="custom" ${t.content_mode === 'custom' ? 'selected' : ''}>Manual content / Template</option>
            </select>
          </label>
          <label class="f-lbl">Attribute list (comma-separated)
            <input class="f-in" id="te-extra-attrs" value="${this._esc(Array.isArray(t.display_attributes) ? t.display_attributes.join(', ') : '')}">
            <div class="rich-chips" id="te-attr-chips" style="margin-top:4px;max-height:74px;overflow-y:auto;"></div>
          </label>
          <label class="f-lbl">Manual content ({{state}}, {{attr.x}}, {{states.id}})<input class="f-in" id="te-custom-body" value="${this._esc(t.custom_body || '')}"></label>
          <div class="f-row">
            <div class="f-lbl" style="flex:1;">Camera entity<div data-te-ep="cam"></div><input type="hidden" id="te-cam" value="${this._esc(t.camera_entity || '')}"></div>
            <div class="f-lbl" style="flex:1;">Remote entity<div data-te-ep="rem"></div><input type="hidden" id="te-rem" value="${this._esc(t.remote_entity || '')}"></div>
          </div>
          <label class="ios-row">
            <span>📅 Curve Scheduler</span>
            <input type="checkbox" class="ios-chk" id="te-sched" ${t.scheduler ? 'checked' : ''}>
          </label>
          <div data-te-ep="sched"></div>
          <input type="hidden" id="te-sched-ent" value="${this._esc(t.scheduler_entity || '')}">
          <div class="f-row">
            <label class="ios-row" style="flex:1;">
              <span>🛡️ Confirm</span>
              <input type="checkbox" class="ios-chk" id="te-confirm" ${t.confirm ? 'checked' : ''}>
            </label>
            <label class="f-lbl" style="width:110px;">PIN (opt.)
              <input class="f-in" id="te-pin" value="${this._esc(t.pin || '')}" placeholder="e.g. 1234">
            </label>
          </div>
          <div class="f-row">
            <label class="f-lbl" style="flex:1;">Show only when state =<input class="f-in" id="te-sw-state" value="${this._esc(Array.isArray(t.show_when?.state) ? t.show_when.state.join(', ') : (t.show_when?.state || ''))}" placeholder="e.g. on, running"></label>
            <label class="f-lbl" style="flex:1;">Hide when =<input class="f-in" id="te-sw-not" value="${this._esc(Array.isArray(t.show_when?.state_not) ? t.show_when.state_not.join(', ') : (t.show_when?.state_not || ''))}" placeholder="e.g. off, idle"></label>
          </div>
          <div class="f-row">
            <label class="f-lbl" style="width:130px;">Tap action
              <select class="f-in" id="te-act">
                <option value="popup" ${!t.force_navigate && t.tap_action?.action !== 'toggle' && t.tap_action?.action !== 'more-info' ? 'selected' : ''}>Apple Popup</option>
                <option value="toggle" ${t.tap_action?.action === 'toggle' ? 'selected' : ''}>Toggle</option>
                <option value="more-info" ${t.tap_action?.action === 'more-info' ? 'selected' : ''}>HA Details</option>
                <option value="navigate" ${t.force_navigate ? 'selected' : ''}>Navigate</option>
              </select>
            </label>
            <label class="f-lbl" style="flex:1;">Navigation path<input class="f-in" id="te-nav" value="${this._esc(t.tap_action?.navigation_path || '')}"></label>
          </div>
          <div class="btn-row" style="margin-top:8px;">
            <button class="pill-action on" data-save-tile="1">Save</button>
            ${!isNew ? `<button class="pill-action" style="color:#ff453a;" data-del-tile="1">Delete</button>` : ''}
          </div>
        </div>
      </div>`;

    const extraInp = modal.querySelector('#te-extra-attrs');
    const attrInp = modal.querySelector('#te-attr');
    const chipsBox = modal.querySelector('#te-attr-chips');

    const renderAttrChips = entId => {
      const a = (entId && this._hass?.states[entId]?.attributes) ? this._hass.states[entId].attributes : {};
      const keys = Object.keys(a).sort();
      const dl = modal.querySelector('#ha-attr-list');
      if (dl) dl.innerHTML = keys.map(k => `<option value="${this._esc(k)}">`).join('');
      if (!chipsBox) return;

      const selected = new Set((extraInp?.value || '').split(',').map(s => s.trim()).filter(Boolean));
      chipsBox.innerHTML = keys.length
        ? keys.map(k => {
          const valStr = typeof a[k] === 'object' && a[k] !== null ? 'obj' : String(a[k] ?? '');
          return `<button type="button" class="mini-chip ${selected.has(k) ? 'on' : ''}" data-pick-attr="${this._esc(k)}" title="${this._esc(valStr)}">${this._esc(k)}</button>`;
        }).join('')
        : '<span class="sub-lbl">No attributes available</span>';

      chipsBox.querySelectorAll('[data-pick-attr]').forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.pickAttr;
          const cur = new Set((extraInp.value || '').split(',').map(s => s.trim()).filter(Boolean));
          if (cur.has(key)) cur.delete(key); else cur.add(key);
          extraInp.value = [...cur].join(', ');
          if (attrInp && !attrInp.value.trim() && cur.size) attrInp.value = key;
          btn.classList.toggle('on', cur.has(key));
        });
      });
    };

    renderAttrChips(t.entity || '');
    this._mountEntityPicker(modal.querySelector('[data-te-ep="entity"]'), {
      value: t.entity || '', label: 'Entity',
      onChange: v => { modal.querySelector('#te-entity').value = v; renderAttrChips(v); }
    });
    const teEntsInp = modal.querySelector('#te-entities');
    const teEntChips = modal.querySelector('#te-ent-chips');
    let groupEnts = (teEntsInp?.value || '').split(',').map(s => s.trim()).filter(Boolean);
    const renderGroupChips = () => {
      if (teEntsInp) teEntsInp.value = groupEnts.join(', ');
      if (!teEntChips) return;
      teEntChips.innerHTML = groupEnts.map(eid => {
        const fn = this._hass?.states[eid]?.attributes?.friendly_name || eid;
        return `<span class="wiz-chip">${this._esc(fn)}<button type="button" data-rm-te-ent="${this._esc(eid)}">✕</button></span>`;
      }).join('');
      teEntChips.querySelectorAll('[data-rm-te-ent]').forEach(b => b.addEventListener('click', () => {
        groupEnts = groupEnts.filter(x => x !== b.dataset.rmTeEnt);
        renderGroupChips();
      }));
    };
    const mountGroupPicker = () => {
      this._mountEntityPicker(modal.querySelector('[data-te-ep="entities"]'), {
        value: '', label: 'Add entity',
        onChange: v => {
          if (!v) return;
          if (!groupEnts.includes(v)) { groupEnts.push(v); renderGroupChips(); }
          mountGroupPicker();
        }
      });
    };
    renderGroupChips();
    mountGroupPicker();
    this._mountEntityPicker(modal.querySelector('[data-te-ep="cam"]'), {
      value: t.camera_entity || '', label: 'Camera', domains: ['camera'],
      onChange: v => { modal.querySelector('#te-cam').value = v; }
    });
    this._mountEntityPicker(modal.querySelector('[data-te-ep="rem"]'), {
      value: t.remote_entity || '', label: 'Remote', domains: ['remote'],
      onChange: v => { modal.querySelector('#te-rem').value = v; }
    });
    this._mountEntityPicker(modal.querySelector('[data-te-ep="sched"]'), {
      value: t.scheduler_entity || '', label: 'Scheduler entity (optional)',
      onChange: v => { modal.querySelector('#te-sched-ent').value = v; }
    });

    const ipHost = modal.querySelector('[data-te-ip="icon"]');
    if (ipHost) {
      this._ensureHaPickers().then(() => {
        if (!ipHost.isConnected) return;
        if (customElements.get('ha-icon-picker')) {
          const ip = document.createElement('ha-icon-picker');
          ip.hass = this._hass;
          ip.value = t.icon || '';
          ip.placeholder = 'Auto (HA default)';
          ip.addEventListener('value-changed', ev => { ev.stopPropagation(); modal.querySelector('#te-icon').value = ev.detail?.value || ''; });
          ipHost.appendChild(ip);
        } else {
          ipHost.innerHTML = `<input class="f-in" value="${this._esc(t.icon || '')}" placeholder="mdi:lightbulb">`;
          ipHost.querySelector('input').addEventListener('input', e => { modal.querySelector('#te-icon').value = e.target.value; });
        }
      });
    }

    extraInp?.addEventListener('input', () => {
      const cur = new Set(extraInp.value.split(',').map(s => s.trim()).filter(Boolean));
      chipsBox?.querySelectorAll('[data-pick-attr]').forEach(btn => btn.classList.toggle('on', cur.has(btn.dataset.pickAttr)));
    });

    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    modal.querySelector('[data-close]')?.addEventListener('click', () => modal.remove());
    modal.querySelector('[data-del-tile]')?.addEventListener('click', () => {
      const tab = this._activeTab || 'all';
      if (!this._prefs.removedByTab) this._prefs.removedByTab = {};
      if (!Array.isArray(this._prefs.removedByTab[tab])) this._prefs.removedByTab[tab] = [];
      if (!this._prefs.removedByTab[tab].includes(t.id)) this._prefs.removedByTab[tab].push(t.id);
      if (Array.isArray(this._prefs.tabItems?.[tab])) {
        this._prefs.tabItems[tab] = this._prefs.tabItems[tab].filter(x => x !== t.id);
      }
      const inOther = Object.entries(this._prefs.tabItems || {}).some(([k, list]) => k !== tab && Array.isArray(list) && list.includes(t.id));
      if (!inOther && t.only_tab === tab) this._prefs.customTiles[t.id] = { _deleted: true };
      this._savePrefs(); modal.remove(); this._render();
    });
    modal.querySelector('[data-save-tile]')?.addEventListener('click', () => {
      const entsRaw = modal.querySelector('#te-entities').value.split(',').map(s => s.trim()).filter(Boolean);
      const dispAttrs = modal.querySelector('#te-extra-attrs').value.split(',').map(s => s.trim()).filter(Boolean);
      const act = modal.querySelector('#te-act').value, nav = modal.querySelector('#te-nav').value.trim();
      const updated = {
        ...t,
        name: modal.querySelector('#te-name').value.trim() || 'Tile',
        room: modal.querySelector('#te-room').value.trim() || undefined,
        entity: modal.querySelector('#te-entity').value.trim() || undefined,
        attribute: modal.querySelector('#te-attr').value.trim() || undefined,
        unit: modal.querySelector('#te-unit').value.trim() || undefined,
        entities: entsRaw.length ? entsRaw : undefined,
        icon: modal.querySelector('#te-icon').value.trim() || undefined,
        color: modal.querySelector('#te-color').value || '#ff9f0a',
        content_mode: modal.querySelector('#te-mode').value,
        display_attributes: dispAttrs.length ? dispAttrs : undefined,
        custom_body: modal.querySelector('#te-custom-body').value.trim() || undefined,
        camera_entity: modal.querySelector('#te-cam').value.trim() || undefined,
        remote_entity: modal.querySelector('#te-rem').value.trim() || undefined,
        scheduler: modal.querySelector('#te-sched').checked,
        scheduler_entity: modal.querySelector('#te-sched-ent').value.trim() || undefined,
        confirm: modal.querySelector('#te-confirm').checked || undefined,
        pin: modal.querySelector('#te-pin').value.trim() || undefined,
        show_when: (() => {
          const stVal = modal.querySelector('#te-sw-state')?.value.trim();
          const notVal = modal.querySelector('#te-sw-not')?.value.trim();
          if (!stVal && !notVal) return t.show_when?.above || t.show_when?.below ? t.show_when : undefined;
          return { ...(t.show_when || {}), state: stVal || undefined, state_not: notVal || undefined };
        })(),
        force_navigate: act === 'navigate',
        tap_action: act === 'navigate' ? { action: 'navigate', navigation_path: nav } : (act === 'popup' ? undefined : { action: act })
      };
      this._prefs.customTiles[updated.id] = updated;
      const nc = Math.max(1, Math.min(maxCols, Number(modal.querySelector('#te-cols')?.value || curSz.c)));
      const nr = Math.max(1, Math.min(maxRows, Number(modal.querySelector('#te-rows')?.value || curSz.r)));
      this._prefs.sizes[updated.id] = { c: nc, r: nr };
      if (isNew) {
        const targetTab = this._activeTab || 'all';
        updated.only_tab = targetTab;
        if (targetTab !== 'all') {
          updated.exclude_all = true;
          if (targetTab.startsWith('area_')) {
            if (!updated.room) {
              const areaName = this._hass?.areas?.[targetTab.slice(5)]?.name;
              if (areaName) updated.room = areaName;
            }
          } else if (!updated.tab) {
            updated.tab = targetTab;
          }
        }
        if (!Array.isArray(this._prefs.tabItems[targetTab])) this._prefs.tabItems[targetTab] = [];
        if (!this._prefs.tabItems[targetTab].includes(updated.id)) this._prefs.tabItems[targetTab].unshift(updated.id);
      }
      this._savePrefs(); modal.remove(); this._render();
    });
    this.shadowRoot.appendChild(modal);
  },

  _openModal(tile, forcePopup = false) {
    if (!forcePopup) {
      if (tile.force_navigate && tile.tap_action?.navigation_path) { this._runAction(tile.tap_action, tile.entity); return; }
      if (tile.tap_action?.action === 'toggle') { this._guardAction(tile, () => this._toggleTile(tile)); return; }
      if (tile.tap_action?.action === 'more-info' && tile.entity && !(Array.isArray(tile.series) && tile.series.length)) {
        this._fire('hass-more-info', { entityId: tile.entity });
        return;
      }
    }
    this._activeModalTile = tile;
    this._modalTab = 'control';
    this._renderModal();
  },

  _closeModal() {
    if (this._modalMediaTimer) { clearInterval(this._modalMediaTimer); this._modalMediaTimer = null; }
    this._activeModalTile = null;
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
  },

  _getRemoteEntity(tile) {
    if (tile.remote_entity?.startsWith('remote.')) return tile.remote_entity;
    if (tile.entity?.startsWith('remote.')) return tile.entity;
    if (!tile.entity || !this._hass) return null;

    const entities = this._hass.entities || {};
    const states = this._hass.states || {};
    const mediaEntity = entities[tile.entity];
    const remoteIds = Object.keys(states).filter(eid =>
      eid.startsWith('remote.') && !entities[eid]?.disabled_by
    );
    const exactId = `remote.${tile.entity.split('.')[1]}`;
    if (remoteIds.includes(exactId)) return exactId;

    if (mediaEntity?.device_id) {
      const sameDevice = remoteIds.filter(eid => entities[eid]?.device_id === mediaEntity.device_id);
      if (sameDevice.length === 1) return sameDevice[0];
      const sameSuffix = sameDevice.find(eid => eid.split('.')[1] === tile.entity.split('.')[1]);
      if (sameSuffix) return sameSuffix;
      if (sameDevice.length) return sameDevice[0];
    }

    const mediaName = String(states[tile.entity]?.attributes?.friendly_name || '').trim().toLowerCase();
    if (mediaName) {
      const sameName = remoteIds.filter(eid =>
        String(states[eid]?.attributes?.friendly_name || '').trim().toLowerCase() === mediaName
      );
      if (sameName.length === 1) return sameName[0];
    }
    return null;
  },

  _getRemoteMediaEntity(tile) {
    if (tile.entity?.startsWith('media_player.')) return tile.entity;
    if (tile.media_entity?.startsWith('media_player.')) return tile.media_entity;
    if (!tile.entity || !this._hass) return null;
    const entities = this._hass.entities || {};
    const devId = entities[tile.entity]?.device_id;
    if (devId) {
      const mp = Object.keys(this._hass.states || {}).find(eid =>
        eid.startsWith('media_player.') && !entities[eid]?.disabled_by && entities[eid]?.device_id === devId
      );
      if (mp) return mp;
    }
    const exactMp = `media_player.${tile.entity.split('.')[1]}`;
    return this._hass.states[exactMp] ? exactMp : null;
  },

  _getRemoteCommands(remoteEntity, tile = null) {
    const reg = this._hass?.entities?.[remoteEntity];
    const dev = reg?.device_id ? this._hass?.devices?.[reg.device_id] : null;
    const platform = tile?.remote_platform || reg?.platform || '';
    const philipsCmds = { up: 'CursorUp', down: 'CursorDown', left: 'CursorLeft', right: 'CursorRight', select: 'Confirm', back: 'Back', home: 'Home', menu: 'Options', vol_up: 'VolumeUp', vol_down: 'VolumeDown', mute: 'Mute' };
    const samsungCmds = { up: 'KEY_UP', down: 'KEY_DOWN', left: 'KEY_LEFT', right: 'KEY_RIGHT', select: 'KEY_ENTER', back: 'KEY_RETURN', home: 'KEY_HOME', menu: 'KEY_MENU', vol_up: 'KEY_VOLUP', vol_down: 'KEY_VOLDOWN', mute: 'KEY_MUTE' };
    const androidCmds = { up: 'DPAD_UP', down: 'DPAD_DOWN', left: 'DPAD_LEFT', right: 'DPAD_RIGHT', select: 'DPAD_CENTER', back: 'BACK', home: 'HOME', menu: 'MENU', vol_up: 'VOLUME_UP', vol_down: 'VOLUME_DOWN', mute: 'VOLUME_MUTE' };
    const platformCommands = {
      samsungtv: samsungCmds,
      samsungtv_smart: samsungCmds,
      philips_titanos: philipsCmds,
      philips_js: philipsCmds,
      philips_tv: philipsCmds,
      philips_tv_remote: philipsCmds,
      apple_tv: { up: 'up', down: 'down', left: 'left', right: 'right', select: 'select', back: 'menu', home: 'home', menu: 'top_menu', vol_up: 'volume_up', vol_down: 'volume_down', mute: 'mute' },
      androidtv_remote: androidCmds
    };
    const isPhilipsFallback = !platformCommands[platform]
      && /philips/i.test(`${platform} ${dev?.manufacturer || ''} ${remoteEntity || ''}`)
      && !/android|google|cast|apple|samsung/i.test(platform);
    return {
      ...androidCmds,
      ...(platformCommands[platform] || (isPhilipsFallback ? philipsCmds : {})),
      ...(tile?.remote_commands || {})
    };
  },

  _getRemoteSliders(tile, mediaEntity, volKey = '') {
    const custom = [], roomLights = [];
    const seen = new Set();
    const reg = this._hass?.entities || {};
    const mpState = mediaEntity ? this._hass?.states[mediaEntity] : null;
    let volume = null;

    if (mpState) {
      seen.add(mediaEntity);
      const vol = Math.round((mpState.attributes?.volume_level ?? 0) * 100);
      volume = {
        kind: 'volume',
        entity: mediaEntity,
        name: 'Volume',
        icon: mpState.attributes?.is_volume_muted ? 'mdi:volume-off' : 'mdi:volume-high',
        min: 0, max: 100, step: 1, val: vol, unit: '%'
      };
    }

    const pushEntity = (s, removable = false) => {
      const eid = typeof s === 'string' ? s : s?.entity;
      const st = eid ? this._hass?.states[eid] : null;
      if (!st || seen.has(eid)) return;
      seen.add(eid);
      const dom = eid.split('.')[0];
      const name = (typeof s === 'object' && s.name) || st.attributes?.friendly_name || eid.split('.')[1];
      const icon = (typeof s === 'object' && s.icon) || st.attributes?.icon || (dom === 'light' ? 'mdi:brightness-6' : 'mdi:tune');
      if (dom === 'light') {
        const val = st.state === 'on' ? Math.round(((st.attributes?.brightness ?? 255) / 255) * 100) : 0;
        custom.push({ kind: 'light', entity: eid, name, icon, min: 0, max: 100, step: 1, val, unit: '%', removable });
      } else if (dom === 'fan') {
        const val = st.state === 'on' ? Math.round(Number(st.attributes?.percentage ?? 0)) : 0;
        custom.push({ kind: 'fan', entity: eid, name, icon, min: 0, max: 100, step: Number(st.attributes?.percentage_step || 1), val, unit: '%', removable });
      } else if (dom === 'cover') {
        const val = Math.round(Number(st.attributes?.current_position ?? (st.state === 'open' ? 100 : 0)));
        custom.push({ kind: 'cover', entity: eid, name, icon, min: 0, max: 100, step: 1, val, unit: '%', removable });
      } else if (dom === 'input_number' || dom === 'number') {
        custom.push({
          kind: 'number', entity: eid, name, icon,
          min: Number(st.attributes?.min ?? 0), max: Number(st.attributes?.max ?? 100),
          step: Number(st.attributes?.step ?? 1), val: Number(st.state || 0),
          unit: st.attributes?.unit_of_measurement || '', removable
        });
      } else if (dom === 'media_player') {
        const val = Math.round((st.attributes?.volume_level ?? 0) * 100);
        custom.push({ kind: 'volume', entity: eid, name, icon, min: 0, max: 100, step: 1, val, unit: '%', removable });
      }
    };

    const devId = reg[mediaEntity || tile.entity]?.device_id;
    if (devId) {
      for (const eid of Object.keys(this._hass?.states || {})) {
        if (eid.startsWith('light.') && !reg[eid]?.disabled_by && !reg[eid]?.hidden_by && reg[eid]?.device_id === devId) {
          pushEntity(eid, false);
        }
      }
    }

    for (const s of (Array.isArray(tile.remote_sliders) ? tile.remote_sliders : [])) pushEntity(s, false);
    const saved = volKey ? (this._prefs?.remoteSliders?.[volKey] || []) : [];
    for (const eid of saved) pushEntity(eid, true);

    if (tile.remote_room_lights !== false) {
      const areaId = this._getTileAreaId(tile);
      if (areaId) {
        for (const [eid, st] of Object.entries(this._hass?.states || {})) {
          if (!eid.startsWith('light.') || seen.has(eid)) continue;
          const re = reg[eid];
          if (re?.disabled_by || re?.hidden_by || re?.entity_category) continue;
          if (this._getEntityAreaId(eid) !== areaId) continue;
          seen.add(eid);
          const val = st.state === 'on' ? Math.round(((st.attributes?.brightness ?? 255) / 255) * 100) : 0;
          roomLights.push({
            kind: 'light',
            entity: eid,
            name: st.attributes?.friendly_name || eid.split('.')[1],
            icon: st.attributes?.icon || 'mdi:lightbulb',
            min: 0, max: 100, step: 1, val, unit: '%'
          });
        }
      }
    }
    return { volume, custom, roomLights };
  },

  _renderNativeRemote(tile, remoteEntity, mediaEntity) {
    const cmds = remoteEntity ? this._getRemoteCommands(remoteEntity, tile) : {};
    const volKey = mediaEntity || remoteEntity || tile.id;
    const { volume, custom, roomLights } = this._getRemoteSliders(tile, mediaEntity, volKey);
    const powerTarget = mediaEntity || remoteEntity;
    const mpState = mediaEntity ? this._hass?.states[mediaEntity] : null;
    const isPlaying = mpState && ['playing', 'buffering'].includes(mpState.state);
    const isMuted = Boolean(mpState?.attributes?.is_volume_muted);

    const hasVolSlider = Boolean(volume);
    const volMode = this._prefs?.remoteVolMode?.[volKey] || tile.remote_volume_mode || (hasVolSlider ? 'slider' : 'buttons');
    const padMode = this._prefs?.remotePadMode?.[volKey] || tile.remote_pad_mode || 'touchpad';

    const renderSlCard = s => `
      <div class="rem-sl-card">
        <div class="rem-sl-top">
          <div class="rem-sl-lbl">
            <ha-icon icon="${this._esc(s.icon)}" style="--mdc-icon-size:16px;opacity:0.8;"></ha-icon>
            <span>${this._esc(s.name)}</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span data-rem-sl-lbl="${this._esc(s.entity)}">${s.val === 0 && s.kind === 'light' ? 'Off' : `${s.val}${s.unit}`}</span>
            ${s.removable ? `<button class="tab-mini" data-rem-del-sl="${this._esc(volKey)}|${this._esc(s.entity)}" title="Remove">✕</button>` : ''}
          </div>
        </div>
        <input type="range" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.val}"
          class="glass-slider" style="--val:${((s.val - s.min) / Math.max(1, s.max - s.min)) * 100}%;"
          data-rem-slider="${this._esc(s.entity)}" data-rem-kind="${s.kind}" data-rem-unit="${this._esc(s.unit)}">
      </div>`;

    const volHtml = (hasVolSlider || remoteEntity) ? `
      <div class="rem-sl-card">
        <div class="rem-sl-top">
          <div class="rem-sl-lbl">
            <ha-icon icon="${isMuted ? 'mdi:volume-off' : 'mdi:volume-high'}" style="--mdc-icon-size:16px;opacity:0.8;"></ha-icon>
            <span>Volume</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            ${volMode === 'slider' && volume ? `<span data-rem-sl-lbl="${this._esc(volume.entity)}">${volume.val}%</span>` : ''}
            ${hasVolSlider ? `<button class="theme-pill" style="padding:2px 8px;font-size:11px;" data-rem-vol-mode="${this._esc(volKey)}" title="Switch between slider & buttons">${volMode === 'slider' ? '− / +' : 'Slider'}</button>` : ''}
          </div>
        </div>
        ${volMode === 'slider' && volume ? `
          <input type="range" min="0" max="100" step="1" value="${volume.val}"
            class="glass-slider" style="--val:${volume.val}%;"
            data-rem-slider="${this._esc(volume.entity)}" data-rem-kind="volume" data-rem-unit="%">
        ` : `
          <div class="btn-row" style="width:100%;">
            <button class="rem-key" style="flex:1;" data-rem-vol-btn="down"><ha-icon icon="mdi:volume-minus" style="--mdc-icon-size:19px;"></ha-icon></button>
            <button class="rem-key" style="flex:1;" data-rem-vol-btn="up"><ha-icon icon="mdi:volume-plus" style="--mdc-icon-size:19px;"></ha-icon></button>
          </div>
        `}
      </div>` : '';

    const customHtml = custom.length ? `<div class="rem-sliders">${custom.map(renderSlCard).join('')}</div>` : '';
    const roomLightsHtml = roomLights.length ? `
      <details class="vac-details">
        <summary>
          <span>${this._t('Room lights ({count})', { count: roomLights.length })}</span>
          <ha-icon icon="mdi:chevron-down" style="--mdc-icon-size:16px;opacity:0.7;"></ha-icon>
        </summary>
        <div class="rem-sliders" style="margin-top:8px;">
          ${roomLights.map(renderSlCard).join('')}
        </div>
      </details>` : '';

    return `
      <div class="rem-shell" data-native-remote="1" data-remote-entity="${this._esc(remoteEntity || '')}" data-media-entity="${this._esc(mediaEntity || '')}">
        <div class="rem-top-row">
          ${powerTarget ? `<button class="circle-btn" data-toggle-eid="${this._esc(powerTarget)}" title="On/Off"><ha-icon icon="mdi:power" style="--mdc-icon-size:19px;"></ha-icon></button>` : '<div></div>'}
          <div style="display:flex;align-items:center;gap:6px;">
            <div class="sub-lbl">${remoteEntity ? (padMode === 'dpad' ? 'Steuerkreuz' : 'Swipe = Nav · Tap = OK') : 'Media & room controls'}</div>
            ${remoteEntity ? `<button class="theme-pill" style="padding:2px 8px;font-size:11px;" data-rem-pad-mode="${this._esc(volKey)}" title="Switch between touchpad & D-pad">${padMode === 'dpad' ? 'Touchpad' : 'D-Pad'}</button>` : ''}
          </div>
          ${mpState ? `<button class="circle-btn ${isMuted ? 'on' : ''}" data-rem-mute="${this._esc(mediaEntity)}" title="Mute"><ha-icon icon="${isMuted ? 'mdi:volume-off' : 'mdi:volume-high'}" style="--mdc-icon-size:18px;"></ha-icon></button>` : (remoteEntity ? `<button class="circle-btn" data-rem="${this._esc(cmds.mute)}" title="Mute"><ha-icon icon="mdi:volume-off" style="--mdc-icon-size:18px;"></ha-icon></button>` : '<div></div>')}
        </div>

        ${remoteEntity ? `
          ${padMode === 'dpad' ? `
            <div class="rem-dpad">
              <div></div>
              <button class="rem-key" data-rem="${this._esc(cmds.up)}" title="Up"><ha-icon icon="mdi:chevron-up" style="--mdc-icon-size:24px;"></ha-icon></button>
              <div></div>
              <button class="rem-key" data-rem="${this._esc(cmds.left)}" title="Left"><ha-icon icon="mdi:chevron-left" style="--mdc-icon-size:24px;"></ha-icon></button>
              <button class="rem-key ok" data-rem="${this._esc(cmds.select)}" title="OK">OK</button>
              <button class="rem-key" data-rem="${this._esc(cmds.right)}" title="Right"><ha-icon icon="mdi:chevron-right" style="--mdc-icon-size:24px;"></ha-icon></button>
              <div></div>
              <button class="rem-key" data-rem="${this._esc(cmds.down)}" title="Down"><ha-icon icon="mdi:chevron-down" style="--mdc-icon-size:24px;"></ha-icon></button>
              <div></div>
            </div>
          ` : `
            <div class="rem-touchpad" data-rem-touchpad="1">
              <span class="rem-pad-dot u"></span>
              <span class="rem-pad-dot d"></span>
              <span class="rem-pad-dot l"></span>
              <span class="rem-pad-dot r"></span>
              <div class="rem-pad-ring">OK</div>
            </div>
          `}
          <div class="rem-nav-row">
            <button class="rem-key" data-rem="${this._esc(cmds.back)}" title="Back"><ha-icon icon="mdi:arrow-left" style="--mdc-icon-size:18px;"></ha-icon></button>
            <button class="rem-key" data-rem="${this._esc(cmds.home)}" title="Home"><ha-icon icon="mdi:home-outline" style="--mdc-icon-size:18px;"></ha-icon></button>
            <button class="rem-key" data-rem="${this._esc(cmds.menu)}" title="Menu"><ha-icon icon="mdi:menu" style="--mdc-icon-size:18px;"></ha-icon></button>
            ${mpState
          ? `<button class="rem-key" data-mp="media_play_pause" title="Play/Pause"><ha-icon icon="${isPlaying ? 'mdi:pause' : 'mdi:play'}" style="--mdc-icon-size:19px;"></ha-icon></button>`
          : `<button class="rem-key" data-rem="${this._esc(cmds.select)}" title="OK">OK</button>`}
          </div>` : ''}

        ${(() => {
          const customSrcs = this._prefs?.remoteSources?.[volKey] || [];
          return `
            <div class="rem-sl-card">
              <div class="rem-sl-top">
                <span>Sources</span>
                <button type="button" class="theme-pill" style="padding:2px 8px;font-size:11px;" data-rem-add-src-tog="${this._esc(volKey)}">+ Add source</button>
              </div>
              ${customSrcs.length ? `
                <div class="rich-chips">
                  ${customSrcs.map((s, i) => `
                    <span class="wiz-chip" style="cursor:pointer;" data-rem-src-run="${this._esc(volKey)}|${i}">
                      ${this._esc(s.label || s.value)}
                      <button type="button" data-rem-src-del="${this._esc(volKey)}|${i}">✕</button>
                    </span>`).join('')}
                </div>` : ''}
              <div data-rem-src-form="1" style="display:none;margin-top:6px;" class="form-grid">
                <div class="rich-chips" style="max-height:84px;overflow-y:auto;">
                  ${Object.entries(this._commonMediaApps()).map(([pkg, lbl]) => `
                    <button type="button" class="mini-chip" data-rem-src-preset="${this._esc(volKey)}|${this._esc(lbl)}|${this._esc(pkg)}">${this._esc(lbl)}</button>
                  `).join('')}
                </div>
                <div class="f-row">
                  <input class="f-in" data-rem-src-lbl="1" placeholder="Label (e.g. Netflix)">
                  <input class="f-in" data-rem-src-val="1" placeholder="Source / App / Cmd">
                </div>
                <button type="button" class="pill-action on" data-rem-src-save="${this._esc(volKey)}">Save</button>
              </div>
            </div>`;
        })()}
        ${volHtml}
        ${customHtml}
        <div data-rem-add-wrap="${this._esc(volKey)}">
          <button type="button" class="theme-pill" style="width:100%;" data-rem-add-sl="${this._esc(volKey)}">+ Add slider (brightness / device)</button>
          <div data-rem-add-picker="1" style="display:none;margin-top:6px;"></div>
        </div>
        ${roomLightsHtml}
      </div>`;
  },

  _bindNativeRemote(modal, tile) {
    const shell = modal.querySelector('[data-native-remote]');
    if (!shell) return;
    const remoteEntity = shell.dataset.remoteEntity || null;
    const mediaEntity = shell.dataset.mediaEntity || null;
    const cmds = remoteEntity ? this._getRemoteCommands(remoteEntity, tile) : {};

    const sendCmd = cmd => {
      if (!remoteEntity || !cmd) return;
      this._haptic('light');
      this._call('remote', 'send_command', { command: [cmd] }, { entity_id: remoteEntity });
      if (mediaEntity) this._refreshMediaEntity(mediaEntity, 'action', 900);
    };

    shell.querySelectorAll('[data-rem]').forEach(b => b.addEventListener('click', () => sendCmd(b.dataset.rem)));

    shell.querySelector('[data-rem-mute]')?.addEventListener('click', () => {
      if (!mediaEntity) return;
      const cur = Boolean(this._hass?.states[mediaEntity]?.attributes?.is_volume_muted);
      this._haptic('light');
      this._call('media_player', 'volume_mute', { entity_id: mediaEntity, is_volume_muted: !cur });
    });

    shell.querySelector('[data-rem-vol-mode]')?.addEventListener('click', e => {
      const k = e.currentTarget.dataset.remVolMode;
      if (!this._prefs.remoteVolMode) this._prefs.remoteVolMode = {};
      const cur = this._prefs.remoteVolMode[k] || tile.remote_volume_mode || 'slider';
      this._prefs.remoteVolMode[k] = cur === 'slider' ? 'buttons' : 'slider';
      this._savePrefs();
      this._renderModal();
    });

    shell.querySelector('[data-rem-pad-mode]')?.addEventListener('click', e => {
      const k = e.currentTarget.dataset.remPadMode;
      if (!this._prefs.remotePadMode) this._prefs.remotePadMode = {};
      const cur = this._prefs.remotePadMode[k] || tile.remote_pad_mode || 'touchpad';
      this._prefs.remotePadMode[k] = cur === 'touchpad' ? 'dpad' : 'touchpad';
      this._savePrefs();
      this._renderModal();
    });

    shell.querySelector('[data-rem-add-sl]')?.addEventListener('click', e => {
      const k = e.currentTarget.dataset.remAddSl;
      const box = shell.querySelector('[data-rem-add-picker]');
      if (!box) return;
      const open = box.style.display === 'none';
      box.style.display = open ? 'block' : 'none';
      if (open && !box.dataset.mounted) {
        box.dataset.mounted = '1';
        this._mountEntityPicker(box, {
          label: 'Choose light / control',
          domains: ['light', 'number', 'input_number', 'fan', 'cover', 'media_player'],
          onChange: eid => {
            if (!eid) return;
            if (!this._prefs.remoteSliders) this._prefs.remoteSliders = {};
            const list = Array.isArray(this._prefs.remoteSliders[k]) ? this._prefs.remoteSliders[k] : [];
            if (!list.includes(eid)) {
              list.push(eid);
              this._prefs.remoteSliders[k] = list;
              this._savePrefs();
              this._renderModal();
            }
          }
        });
      }
    });

    shell.querySelectorAll('[data-rem-del-sl]').forEach(b => b.addEventListener('click', () => {
      const [k, eid] = b.dataset.remDelSl.split('|');
      if (!this._prefs.remoteSliders?.[k]) return;
      this._prefs.remoteSliders[k] = this._prefs.remoteSliders[k].filter(x => x !== eid);
      this._savePrefs();
      this._renderModal();
    }));

    shell.querySelector('[data-rem-add-src-tog]')?.addEventListener('click', () => {
      const f = shell.querySelector('[data-rem-src-form]');
      if (f) f.style.display = f.style.display === 'none' ? 'flex' : 'none';
    });
    shell.querySelectorAll('[data-rem-src-preset]').forEach(b => b.addEventListener('click', () => {
      const [k, lbl, val] = b.dataset.remSrcPreset.split('|');
      if (!this._prefs.remoteSources) this._prefs.remoteSources = {};
      if (!Array.isArray(this._prefs.remoteSources[k])) this._prefs.remoteSources[k] = [];
      if (!this._prefs.remoteSources[k].some(x => x.value === val)) {
        this._prefs.remoteSources[k].push({ label: lbl, value: val });
        this._savePrefs();
        this._renderModal();
      }
    }));
    shell.querySelector('[data-rem-src-save]')?.addEventListener('click', e => {
      const k = e.currentTarget.dataset.remSrcSave;
      const lbl = shell.querySelector('[data-rem-src-lbl]')?.value.trim();
      const val = shell.querySelector('[data-rem-src-val]')?.value.trim();
      if (!val) { this._toast('Please enter a value', true); return; }
      if (!this._prefs.remoteSources) this._prefs.remoteSources = {};
      if (!Array.isArray(this._prefs.remoteSources[k])) this._prefs.remoteSources[k] = [];
      this._prefs.remoteSources[k].push({ label: lbl || val, value: val });
      this._savePrefs();
      this._renderModal();
    });
    shell.querySelectorAll('[data-rem-src-del]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      const [k, idx] = b.dataset.remSrcDel.split('|');
      if (!this._prefs.remoteSources?.[k]) return;
      this._prefs.remoteSources[k].splice(Number(idx), 1);
      this._savePrefs();
      this._renderModal();
    }));
    shell.querySelectorAll('[data-rem-src-run]').forEach(chip => chip.addEventListener('click', () => {
      const [k, idx] = chip.dataset.remSrcRun.split('|');
      const src = this._prefs.remoteSources?.[k]?.[Number(idx)];
      if (!src?.value) return;
      this._haptic('light');
      if (mediaEntity) this._call('media_player', 'select_source', { entity_id: mediaEntity, source: src.value });
      else if (remoteEntity) this._call('remote', 'turn_on', { entity_id: remoteEntity, activity: src.value });
    }));

    shell.querySelectorAll('[data-rem-vol-btn]').forEach(b => b.addEventListener('click', () => {
      const dir = b.dataset.remVolBtn;
      this._haptic('light');
      if (mediaEntity) this._call('media_player', dir === 'up' ? 'volume_up' : 'volume_down', { entity_id: mediaEntity });
      else if (remoteEntity) sendCmd(dir === 'up' ? cmds.vol_up : cmds.vol_down);
    }));

    const pad = shell.querySelector('[data-rem-touchpad]');
    if (pad && remoteEntity) {
      let active = false, sx = 0, sy = 0, lx = 0, ly = 0, moved = false, lastStepTs = 0;
      const spawnRipple = (clientX, clientY) => {
        const r = pad.getBoundingClientRect();
        const rip = document.createElement('span');
        rip.className = 'rem-pad-ripple';
        rip.style.left = `${clientX - r.left}px`;
        rip.style.top = `${clientY - r.top}px`;
        pad.appendChild(rip);
        setTimeout(() => rip.remove(), 360);
      };

      pad.addEventListener('pointerdown', e => {
        e.stopPropagation();
        active = true;
        try { pad.setPointerCapture(e.pointerId); } catch { }
        sx = lx = e.clientX;
        sy = ly = e.clientY;
        moved = false;
      });

      pad.addEventListener('pointermove', e => {
        if (!active) return;
        const dx = e.clientX - lx, dy = e.clientY - ly;
        if (Math.hypot(e.clientX - sx, e.clientY - sy) > 12) moved = true;
        const now = Date.now();
        if (Math.hypot(dx, dy) >= 34 && now - lastStepTs >= 150) {
          lastStepTs = now;
          lx = e.clientX;
          ly = e.clientY;
          if (Math.abs(dx) > Math.abs(dy)) sendCmd(dx > 0 ? cmds.right : cmds.left);
          else sendCmd(dy > 0 ? cmds.down : cmds.up);
        }
      });

      pad.addEventListener('pointerup', e => {
        if (!active) return;
        active = false;
        if (!moved) {
          spawnRipple(e.clientX, e.clientY);
          sendCmd(cmds.select);
        }
      });

      pad.addEventListener('pointercancel', () => { active = false; });
    }

    shell.querySelectorAll('[data-rem-slider]').forEach(sl => {
      const eid = sl.dataset.remSlider;
      const kind = sl.dataset.remKind;
      const unit = sl.dataset.remUnit || '';
      const lbl = shell.querySelector(`[data-rem-sl-lbl="${eid}"]`);
      const min = Number(sl.min || 0), max = Number(sl.max || 100);

      sl.addEventListener('pointerdown', e => e.stopPropagation());
      sl.addEventListener('input', () => {
        const v = Number(sl.value);
        sl.style.setProperty('--val', `${((v - min) / Math.max(1, max - min)) * 100}%`);
        if (lbl) lbl.textContent = (v === 0 && kind === 'light') ? 'Off' : `${v}${unit}`;
      });
      sl.addEventListener('change', () => {
        const v = Number(sl.value);
        if (kind === 'volume') this._call('media_player', 'volume_set', { entity_id: eid, volume_level: v / 100 });
        else if (kind === 'light') v <= 0 ? this._call('light', 'turn_off', { entity_id: eid }) : this._call('light', 'turn_on', { entity_id: eid, brightness_pct: v });
        else if (kind === 'fan') v <= 0 ? this._call('fan', 'turn_off', { entity_id: eid }) : this._call('fan', 'set_percentage', { entity_id: eid, percentage: v });
        else if (kind === 'cover') this._call('cover', 'set_cover_position', { entity_id: eid, position: v });
        else if (kind === 'number') this._call(eid.split('.')[0], 'set_value', { entity_id: eid, value: v });
      });
    });
  },

  _renderModal() {
    const existing = this.shadowRoot.querySelector('.modal-backdrop');
    const wasOpen = Boolean(existing);
    existing?.remove();
    const tile = this._activeModalTile;
    if (!tile || !this._hass) return;

    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    const domain = tile.entity ? tile.entity.split('.')[0] : null;
    const st = tile.entity ? this._hass.states[tile.entity] : null;
    const schedEntity = tile.scheduler_entity || tile.entity;
    let body = '';
    if (this._modalTab === 'auto') {
      const autos = this._getTileAutomations(tile);
      body = `
        <div class="form-grid" style="width:100%;">
          ${autos.length ? autos.map(aid => {
        const as = this._hass.states[aid];
        if (!as) return '';
        const idAttr = as.attributes?.id;
        const last = as.attributes?.last_triggered
          ? new Date(as.attributes.last_triggered).toLocaleString(this._i18nLocale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
          : 'Never';
        return `
              <div class="modal-row" style="width:100%;box-sizing:border-box;">
                <div class="modal-row-top" style="justify-content:space-between;gap:8px;">
                  <div style="min-width:0;">
                    <div class="modal-row-name">${this._esc(as.attributes?.friendly_name || aid)}</div>
                    <div class="modal-row-sub">${this._t('Last: {value}', { value: last })}</div>
                  </div>
                  <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
                    <button class="q-btn" data-auto-run="${aid}" title="Run">▶</button>
                    ${idAttr ? `<button class="q-btn" data-auto-ed="${idAttr}" title="Edit in HA">⚙️</button>` : ''}
                    <input type="checkbox" class="ios-chk" data-modal-auto="${aid}" ${as.state === 'on' ? 'checked' : ''}>
                  </div>
                </div>
              </div>`;
      }).join('') : `<div class="sub-lbl" style="text-align:center;padding:16px 0;">No automations linked.</div>`}
          <div class="btn-row" style="margin-top:6px;">
            <button class="pill-action" data-auto-new="1">+ New automation</button>
          </div>
        </div>`;
    } else if (this._modalTab === 'scheduler' && schedEntity) {
      body = `<div class="sched-mount" data-modal-sched="${this._esc(schedEntity)}"></div>`;
    } else if (this._modalTab === 'logbook' && tile.entity) {
      body = `<div class="log-list" data-modal-log="${this._esc(tile.entity)}"><div class="sub-lbl">Loading history…</div></div>`;
    } else if (this._modalTab === 'notify' && tile.entity) {
      body = `<div data-modal-notify="${this._esc(tile.entity)}" style="width:100%;"></div>`;
    } else if (tile.widget_type === 'trash') {
      body = `<div class="trash-list" data-modal-trash="1" style="width:100%;"><div class="sub-lbl">Loading dates…</div></div>`;
    } else if (tile.widget_type === 'energy_flow') {
      const val = id => id ? Math.round(Number(this._hass.states[id]?.state || 0)) : 0;
      const pv = val(tile.solar_entity);
      const bat = tile.invert_battery ? -val(tile.battery_entity) : val(tile.battery_entity);
      const grid = tile.invert_grid ? -val(tile.grid_entity) : val(tile.grid_entity);
      const home = val(tile.home_entity);
      const soc = tile.soc_entity ? (this._hass.states[tile.soc_entity]?.state ?? '–') : '–';
      const eSeries = [tile.solar_entity, tile.home_entity, tile.grid_entity, tile.battery_entity].filter(Boolean).map(e => ({ entity: e }));
      body = `
        <div class="center-col" style="width:100%;">
          <div class="energy-svg-wrap" style="height:140px;" data-modal-energy="1">${this._renderEnergyFlowSvg(tile)}</div>
          <div class="stat-grid" style="grid-template-columns:repeat(2,1fr);">
            <div class="stat-box"><span>Solar</span><b style="color:#ffd60a;">${this._fmtWatt(pv)}</b></div>
            <div class="stat-box"><span>Home</span><b style="color:#64d2ff;">${this._fmtWatt(home)}</b></div>
            <div class="stat-box"><span>Battery (${soc}%)</span><b style="color:#30d158;">${this._fmtWatt(bat, true)}</b></div>
            <div class="stat-box"><span>${grid <= -10 ? 'Export' : 'Grid'}</span><b style="color:${grid >= 10 ? '#ff453a' : '#0a84ff'};">${this._fmtWatt(Math.abs(grid))}</b></div>
          </div>
          ${eSeries.length ? `<div class="hist-wrap" data-modal-energy-hist="1" style="width:100%;margin-top:8px;"></div>` : ''}
        </div>`;
    } else if (Array.isArray(tile.entities)) {
      const ctrlEnts = tile.entities.filter(e => this._isControllableDomain(e.split('.')[0]));
      const anyOn = ctrlEnts.some(e => ['on', 'open', 'unlocked', 'playing', 'heat'].includes(this._hass.states[e]?.state));
      const gb = this._getGroupBrightnessInfo(tile.entities);
      body = `
        ${ctrlEnts.length ? `
        <div class="btn-row" style="margin-bottom:14px;">
          <button class="pill-action ${anyOn ? 'on' : ''}" data-group-toggle="1">${anyOn ? 'Turn all off' : 'Turn all on'}</button>
          ${gb.lights.length ? `<button class="pill-action" data-save-group-scene="1">✨ As scene</button>` : ''}
        </div>` : ''}
        ${gb.lights.length ? `
          <div class="modal-row" style="margin-bottom:12px;">
            <div class="modal-row-top" style="justify-content:space-between;">
              <div class="modal-row-name">Brightness (avg)</div>
              <div style="display:flex;align-items:center;gap:8px;">
                <div class="modal-row-sub" data-group-bri-lbl="1">${gb.avg > 0 ? gb.avg + '%' : 'Off'}</div>
                ${gb.lights.some(e => {
        const st = this._hass.states[e];
        const members = Array.isArray(st?.attributes?.entity_id) ? st.attributes.entity_id : [e];
        return members.some(m => (this._hass.states[m]?.attributes?.supported_color_modes || []).some(cm => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy', 'color_temp'].includes(cm)));
      })
            ? `<button type="button" class="apple-color-btn" data-group-cw-btn="1" title="All lights in color wheel"></button>` : ''}
              </div>
            </div>
            <input type="range" min="0" max="100" value="${gb.avg}" class="apple-slider" data-group-bri="1">
            <div data-group-cw-host="1" style="display:none;margin-top:6px;"></div>
          </div>` : ''}
        ${(() => {
          const entSet = new Set(tile.entities);
          const relScenes = this._getScenes().filter(sc => {
            const se = sc.attributes?.entity_id;
            return Array.isArray(se) && se.some(e => entSet.has(e));
          });
          if (!relScenes.length) return '';
          return `
            <div class="scene-bar" style="margin-bottom:12px;padding-bottom:4px;">
              ${relScenes.map(sc => {
            const fn = sc.attributes?.friendly_name || sc.entity_id.split('.')[1];
            const pic = sc.attributes?.entity_picture;
            const cols = this._getHuePalette(sc.entity_id, sc);
            const isDyn = sc.entity_id.startsWith('script.ahgc_dyn_'), isAct = this._isSceneActive(sc), isRun = isDyn && isAct;
            return `<button class="scene-pill ${isAct ? 'active' : ''}" data-modal-scene="${sc.entity_id}"><div class="hue-orb ${isDyn ? 'is-dyn' : ''} ${isRun ? 'is-running' : ''}" style="${pic ? '' : this._hueOrbStyle(cols)}">${pic ? `<img src="${pic}" alt="">` : ''}</div><span>${this._esc(fn)}</span></button>`;
          }).join('')}
            </div>`;
        })()}
        ${tile.entities.some(e => e.startsWith('sensor.')) ? `<div class="hist-wrap" data-modal-group-hist="1" style="width:100%;margin-bottom:12px;"></div>` : ''}
        <div class="modal-list">
          ${tile.entities.map(eid => {
          const dom = eid.split('.')[0];
          const s = this._hass.states[eid], isCtrl = this._isControllableDomain(dom);
          const isOn = ['on', 'open', 'unlocked', 'playing', 'heat'].includes(s?.state), isL = dom === 'light';
          const bri = isOn ? Math.round(((s?.attributes?.brightness ?? 255) / 255) * 100) : 0;
          const modes = s?.attributes?.supported_color_modes || [];
          const isDimmable = isL && (s?.attributes?.brightness != null || modes.some(m => m !== 'onoff'));
          const hasCt = modes.includes('color_temp'), hasRgb = modes.some(m => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'].includes(m));
          const subTxt = isCtrl ? (isL ? (isOn ? bri + '%' : 'Off') : this._formatState(s)) : this._formatState(s);
          const ico = s?.attributes?.icon || (isL ? 'mdi:lightbulb' : (isCtrl ? 'mdi:power' : 'mdi:gauge'));
          return `
              <div class="modal-row">
                <div class="modal-row-top">
                  ${isCtrl
                    ? `<button class="modal-dot ${isOn ? 'on' : ''}" data-toggle-eid="${eid}"><ha-icon icon="${this._esc(ico)}" style="--mdc-icon-size:18px;"></ha-icon></button>`
                    : `<button class="modal-dot" data-info-eid="${eid}" title="HA details"><ha-icon icon="${this._esc(ico)}" style="--mdc-icon-size:18px;"></ha-icon></button>`}
                  <div style="flex:1;min-width:0;"><div class="modal-row-name">${this._esc(s?.attributes?.friendly_name || eid)}</div><div class="modal-row-sub" data-sub-eid="${eid}">${this._esc(subTxt)}</div></div>
                  ${hasRgb ? `<button class="apple-color-btn" data-open-color="${eid}" data-has-rgb="1" data-has-ct="${hasCt ? 1 : 0}" title="Color"></button>` : ''}
                </div>
                ${isDimmable ? `<input type="range" min="0" max="100" value="${bri}" class="apple-slider" data-bri-eid="${eid}">` : ''}
                ${hasCt ? `<input type="range" min="${s?.attributes?.min_color_temp_kelvin || 2200}" max="${s?.attributes?.max_color_temp_kelvin || 6500}" value="${s?.attributes?.color_temp_kelvin || 3200}" class="ct-slider" data-ct-eid="${eid}">` : ''}
              </div>`;
        }).join('')}
        </div>`;
    } else if (domain === 'light' && st) {
      const isOn = st.state === 'on', isDimmable = this._isLightDimmable(tile.entity);
      const bri = isOn ? Math.round(((st.attributes.brightness ?? 255) / 255) * 100) : 0;
      const modes = st.attributes.supported_color_modes || [];
      const hasCt = modes.includes('color_temp'), hasRgb = modes.some(m => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'].includes(m));
      const presets = ['#ffd28a', '#fff4e0', '#d8e8ff', '#ff5e57', '#ff9f0a', '#30d158', '#0a84ff', '#bf5af2'];
      const alSw = Object.values(this._hass.states).find(s =>
        s.entity_id.startsWith('switch.adaptive_lighting_') &&
        !s.entity_id.includes('adapt_') && !s.entity_id.includes('sleep_') &&
        Array.isArray(s.attributes?.lights) && s.attributes.lights.includes(tile.entity)
      );
      body = `
        <div class="center-col">
          <div class="big-val" data-sub-eid="${tile.entity}">${isOn ? (isDimmable ? bri + '%' : 'On') : 'Off'}</div>
          ${isDimmable
            ? `<div class="v-slider-wrap" data-vslider-eid="${tile.entity}"><div class="v-slider-fill" style="height:${bri}%"></div><ha-icon icon="mdi:brightness-6" class="v-slider-ico"></ha-icon></div>`
            : `<button class="pill-action ${isOn ? 'on' : ''}" data-toggle-eid="${tile.entity}">${isOn ? 'Turn off' : 'Turn on'}</button>`}
          ${alSw ? `<button class="pill-action ${alSw.state === 'on' ? 'on' : ''}" data-toggle-eid="${this._esc(alSw.entity_id)}">☀️ Adaptive Lighting</button>` : ''}
          ${hasCt ? `<div class="sub-lbl">Color temperature</div><input type="range" min="${st.attributes.min_color_temp_kelvin || 2200}" max="${st.attributes.max_color_temp_kelvin || 6500}" value="${st.attributes.color_temp_kelvin || 3200}" class="ct-slider" data-ct-eid="${tile.entity}">` : ''}
          ${hasRgb ? `<div class="swatches">${presets.map(c => `<button class="swatch" style="background:${c}" data-preset-rgb="${c}" data-eid="${tile.entity}"></button>`).join('')}<button class="apple-color-btn" data-open-color="${tile.entity}" data-has-rgb="1" data-has-ct="${hasCt ? 1 : 0}" title="Color"></button></div>` : ''}
        </div>`;
    } else if (domain === 'climate' && st) {
      const cur = st.attributes.current_temperature, target = Number(st.attributes.temperature ?? 20);
      const minT = Number(st.attributes.min_temp ?? 5), maxT = Number(st.attributes.max_temp ?? 30), modes = st.attributes.hvac_modes || ['heat', 'off'];
      const climatePresetDefs = [{ id: 'away', label: 'Away' }, { id: 'day', label: 'Day' }, { id: 'night', label: 'Night' }];
      const savedClimatePresets = this._userPrefs?.climatePresets?.[tile.entity] || {};
      const presetCount = climatePresetDefs.filter(p => {
        const raw = savedClimatePresets[p.id];
        return raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw));
      }).length;
      const isCool = st.attributes.hvac_action === 'cooling' || st.state === 'cool';
      const isOff = st.state === 'off';
      const dialCol = isOff ? '#8e8e93' : (isCool ? '#0a84ff' : '#ff9f0a');
      body = `
        <div class="center-col" style="width:100%;">
          <div class="dial-wrap" data-climate-dial="1" data-min="${minT}" data-max="${maxT}" data-val="${target}" data-cur="${cur ?? ''}">
            <svg class="dial-svg" viewBox="0 0 220 220">
              <defs><filter id="ahgc-dial-glow"><feGaussianBlur stdDeviation="3.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
              <path data-dial-bg="1" fill="none" stroke="rgba(128,128,128,0.24)" stroke-width="18" stroke-linecap="round"/>
              <path data-dial-fg="1" fill="none" stroke="${dialCol}" stroke-width="18" stroke-linecap="round" filter="url(#ahgc-dial-glow)"/>
              <circle data-dial-cur="1" r="5" fill="#fff" opacity="0.85" style="display:none;"/>
              <circle data-dial-knob="1" r="13" fill="#fff" stroke="${dialCol}" stroke-width="4"/>
            </svg>
            <div class="dial-center">
              <div class="sub-lbl" data-climate-sub="1">${st.attributes.hvac_action || st.state}</div>
              <div class="big-val" data-climate-target="1">${target.toFixed(1)}°</div>
              <div class="sub-lbl">${this._t('Current {value} °C', { value: cur ?? '–' })}</div>
            </div>
          </div>
          <div class="btn-row" style="margin-top:2px;">
            <button class="circle-btn" data-temp-delta="-0.5">−</button>
            <button class="circle-btn" data-temp-delta="0.5">+</button>
          </div>
          <div class="btn-row" style="margin-top:6px;">
            ${modes.map(m => `<button class="pill-action ${st.state === m ? 'on' : ''}" data-hvac-mode="${m}">${m === 'heat' ? 'Heat' : (m === 'off' ? 'Off' : m)}</button>`).join('')}
            <button class="pill-action" data-toggle-cpresets="1">Presets${presetCount ? ` (${presetCount})` : ''} ▾</button>
          </div>
          <div class="form-grid" data-cpresets-box="1" style="display:none;width:100%;margin-top:8px;padding:10px;border-radius:14px;background:rgba(128,128,128,0.14);box-sizing:border-box;">
            ${climatePresetDefs.map(p => {
        const raw = savedClimatePresets[p.id];
        const value = raw === undefined || raw === null || raw === '' || !Number.isFinite(Number(raw)) ? '' : Number(raw);
        return `<div class="f-row" style="align-items:end;">
                <label class="f-lbl" style="flex:1;">${p.label} · °C<input class="f-in" type="number" min="${minT}" max="${maxT}" step="0.5" value="${value}" data-climate-preset-value="${p.id}"></label>
                <button class="pill-action" data-climate-preset="${p.id}" ${value === '' ? 'disabled' : ''}>Set</button>
              </div>`;
      }).join('')}
            <button class="pill-action on" data-save-climate-presets="1">Save presets</button>
          </div>
          <div class="hist-wrap" data-modal-hist="${this._esc(tile.entity)}" data-hist-attr="current_temperature" style="width:100%;margin-top:8px;"></div>
        </div>`;
    } else if (domain === 'remote' && st) {
      const mediaEntity = this._getRemoteMediaEntity(tile);
      body = this._renderNativeRemote(tile, tile.entity, mediaEntity);
    } else if (domain === 'media_player' && st) {
      const mst = this._resolveMediaState(tile.entity) || st;
      const a = { ...(st.attributes || {}), ...(mst.attributes || {}) };
      const sources = st.attributes?.source_list || a.source_list || [];
      const fresh = this._hasFreshMedia(mst, tile);
      const pic = fresh ? (a.entity_picture_local || a.entity_picture || '') : '';
      const appLbl = this._formatAppName(a.app_name || a.app_id || a.source || '');
      const title = fresh ? (a.media_title || appLbl || mst.state) : (mst.state === 'on' ? (appLbl || 'On') : mst.state);
      const artist = fresh ? [a.media_artist, a.media_album_name].filter(Boolean).join(' · ') : '';
      const feat = Number(st.attributes?.supported_features || a.supported_features || 0);
      const canSeek = (feat & 2) !== 0, canShuffle = (feat & 32768) !== 0, canRepeat = (feat & 262144) !== 0;
      const mt = this._getMediaTiming(mst);
      const dur = mt.dur, pos = mt.pos, isPlaying = mt.playing;
      const fmtT = s => { const n = Math.max(0, Math.floor(Number(s) || 0)); return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };
      const repMode = a.repeat || 'off';
      const remoteEntity = this._getRemoteEntity(tile);
      body = `
        <div class="center-col" style="width:100%;">
          <div class="mp-art-wrap ${remoteEntity ? 'compact' : ''}" data-mp-art-wrap="1" style="${pic ? '' : 'display:none;'}"><img class="mp-art" data-mp-art="1" src="${this._esc(pic)}" alt=""></div>
          <div class="mp-title" data-mp-title="1">${this._esc(title)}</div>
          <div class="mp-artist" data-mp-artist="1" style="${artist ? '' : 'display:none;'}">${this._esc(artist)}</div>
          <div class="mp-prog-wrap" data-mp-prog-wrap="1" style="${dur > 0 ? '' : 'display:none;'}">
            <input type="range" min="0" max="${Math.max(1, Math.floor(dur))}" value="${Math.floor(pos)}" class="apple-slider" data-mp-seek="${tile.entity}" ${canSeek ? '' : 'disabled'}>
            <div class="mp-times"><span data-mp-pos="1">${fmtT(pos)}</span><span data-mp-dur="1">${fmtT(dur)}</span></div>
          </div>
          <div class="btn-row" style="margin:4px 0;">
            ${canShuffle ? `<button class="circle-btn ${a.shuffle ? 'on' : ''}" data-mp-shuffle="1" title="Shuffle"><ha-icon icon="mdi:shuffle" style="--mdc-icon-size:18px;"></ha-icon></button>` : ''}
            <button class="circle-btn" data-mp="media_previous_track" title="Back"><ha-icon icon="mdi:skip-previous" style="--mdc-icon-size:20px;"></ha-icon></button>
            <button class="circle-btn on" data-mp="media_play_pause" data-mp-pp="1" title="${isPlaying ? 'Pause' : 'Play'}"><ha-icon icon="${isPlaying ? 'mdi:pause' : 'mdi:play'}" style="--mdc-icon-size:22px;"></ha-icon></button>
            <button class="circle-btn" data-mp="media_next_track" title="Next"><ha-icon icon="mdi:skip-next" style="--mdc-icon-size:20px;"></ha-icon></button>
            ${canRepeat ? `<button class="circle-btn ${repMode !== 'off' ? 'on' : ''}" data-mp-repeat="1" title="Repeat"><ha-icon icon="${repMode === 'one' ? 'mdi:repeat-once' : 'mdi:repeat'}" style="--mdc-icon-size:18px;"></ha-icon></button>` : ''}
          </div>
          ${sources.length ? `<select class="f-in" data-source-eid="${tile.entity}">${sources.map(src => `<option value="${this._esc(src)}" ${a.source === src ? 'selected' : ''}>${this._esc(src)}</option>`).join('')}</select>` : ''}
          ${this._renderNativeRemote(tile, remoteEntity, tile.entity)}
        </div>`;
    } else if (domain === 'vacuum' && st) {
      const v = this._getVacuumDetails(tile);
      const mapCam = this._getVacuumMapCamera(tile);
      const cam = mapCam ? this._hass.states[mapCam]?.attributes?.entity_picture : null;
      const vRooms = this._getVacuumRooms(tile);
      const lowCount = v.consumables.filter(c => c.val <= 10).length;
      const metaParts = [];
      if (!v.alertText && v.statusText) metaParts.push(v.statusText);
      if (v.bat !== undefined) metaParts.push(this._t('Battery {value}%', { value: v.bat }));

      body = `
        <div class="center-col" style="width:100%;">
          ${v.alertText ? `<div class="vac-alert">⚠️ ${this._esc(v.alertText)}</div>` : ''}
          ${cam ? `
            <div class="map-zoom-wrap" data-zoom-wrap="1" data-zoom-title="${this._esc(tile.name)}">
              <img src="${cam}" alt="Map">
              <div class="map-zoom-ctrls">
                <button class="map-zbtn" data-z="in">+</button>
                <button class="map-zbtn" data-z="out">−</button>
                <button class="map-zbtn" data-z="reset">1:1</button>
                <button class="map-zbtn" data-z="full" title="Fullscreen">⛶</button>
              </div>
            </div>` : ''}
          ${metaParts.length ? `<div class="sub-lbl">${this._esc(metaParts.join(' · '))}</div>` : ''}

          <div class="vac-actions">
            <div class="vac-act-wrap"><button class="circle-btn on" data-vac="start" title="Start"><ha-icon icon="mdi:play"></ha-icon></button><span>Start</span></div>
            <div class="vac-act-wrap"><button class="circle-btn" data-vac="pause" title="Pause"><ha-icon icon="mdi:pause"></ha-icon></button><span>Pause</span></div>
            <div class="vac-act-wrap"><button class="circle-btn" data-vac="return_to_base" title="Docked"><ha-icon icon="mdi:home-import-outline"></ha-icon></button><span>Docked</span></div>
            <div class="vac-act-wrap"><button class="circle-btn" data-vac="locate" title="Locate"><ha-icon icon="mdi:map-marker-radius"></ha-icon></button><span>Locate</span></div>
          </div>

          ${vRooms.length ? `
            <div class="vac-section-lbl">Room cleaning</div>
            <div class="vac-rooms" style="justify-content:flex-start;margin-top:0;">
              ${vRooms.map(r => `<button class="vac-room-btn" data-vac-seg="${r.id}">${this._esc(r.name)}</button>`).join('')}
            </div>
            <button class="pill-action on" data-vac-clean-sel="1" style="display:none;width:100%;">Vacuum selection</button>
          ` : ''}

          ${v.consumables.length ? `
            <details class="vac-details">
              <summary>
                <span>Maintenance & accessories</span>
                <span style="display:flex;align-items:center;gap:6px;">
                  ${lowCount ? `<span class="vac-warn-badge">${this._t('{count} check', { count: lowCount })}</span>` : ''}
                  <ha-icon icon="mdi:chevron-down" style="--mdc-icon-size:16px;opacity:0.7;"></ha-icon>
                </span>
              </summary>
              <div class="cons-list">
                ${v.consumables.map(c => `
                  <div class="cons-item">
                    <div class="cons-top">
                      <span>${c.label}: <b>${c.val}%</b></span>
                      <button class="tab-mini" data-reset-cons="${c.key}" title="Reset">↻</button>
                    </div>
                    <div class="cons-bar"><div class="cons-fill ${c.val <= 10 ? 'crit' : (c.val <= 25 ? 'warn' : '')}" style="width:${Math.min(100, c.val)}%"></div></div>
                  </div>`).join('')}
              </div>
            </details>
          ` : ''}
        </div>`;
    } else if (domain === 'lawn_mower' && st) {
      const bat = tile.battery_entity ? this._hass.states[tile.battery_entity]?.state : null;
      body = `<div class="center-col"><div class="big-val">${st.state}</div>${bat ? `<div class="sub-lbl">${this._t('Battery: {value}%', { value: bat })}</div>` : ''}<div class="btn-row" style="margin-top:12px;"><button class="pill-action on" data-mower="start_mowing">Mow</button><button class="pill-action" data-mower="pause">Pause</button><button class="pill-action" data-mower="dock">Dock</button></div></div>`;
    } else if (domain === 'person' && st) {
      const curH = Number(this._userPrefs?.mapHours?.[tile.entity] ?? tile.hours_to_show ?? 0);
      const hOpts = [[0, 'Live'], [2, '2h'], [6, '6h'], [12, '12h'], [24, '24h']];
      body = `
        <div class="center-col" style="width:100%;">
          <div class="ha-map-host modal-map" data-modal-map="${this._esc(tile.entity)}"></div>
          <div class="seg-ctrl" style="width:100%;margin-top:4px;">
            ${hOpts.map(([h, lbl]) => `<button type="button" class="seg-btn ${curH === h ? 'active' : ''}" data-map-hours="${h}">${lbl}</button>`).join('')}
          </div>
          <div class="sub-lbl" style="margin:4px 0;">${this._t('Location: {value}', { value: this._esc(st.state) })}</div>
          ${tile.tap_action?.navigation_path ? `<button class="pill-action on" data-go-nav="1">Open dashboard</button>` : ''}
        </div>`;
    } else if (domain === 'cover' && st) {
      const feat = Number(st.attributes.supported_features || 0);
      const hasPos = (feat & 4) !== 0 || st.attributes.current_position != null;
      const hasTilt = (feat & 128) !== 0 || st.attributes.current_tilt_position != null;
      const pos = hasPos ? Math.round(Number(st.attributes.current_position ?? (st.state === 'open' ? 100 : 0))) : null;
      const tilt = hasTilt ? Math.round(Number(st.attributes.current_tilt_position ?? 0)) : null;
      body = `
        <div class="center-col" style="width:100%;">
          <div class="big-val" data-cov-pos-lbl="1">${pos != null ? pos + '%' : (st.state === 'open' ? 'Unlocked' : 'Closed')}</div>
          ${hasPos ? `<div class="v-slider-wrap" data-cov-vslider="${tile.entity}"><div class="v-slider-fill" style="height:${pos}%;background:linear-gradient(180deg,#64d2ff,#0a84ff);"></div><ha-icon icon="mdi:window-shutter" class="v-slider-ico"></ha-icon></div>` : ''}
          ${hasTilt ? `<div class="sub-lbl">${this._t('Tilt ({value}%)', { value: tilt })}</div><input type="range" min="0" max="100" value="${tilt}" class="apple-slider" data-cov-tilt="${tile.entity}">` : ''}
          <div class="btn-row">
            <button class="pill-action ${st.state === 'open' ? 'on' : ''}" data-cov="open_cover">Open</button>
            <button class="pill-action" data-cov="stop_cover">Stop</button>
            <button class="pill-action ${st.state === 'closed' ? 'on' : ''}" data-cov="close_cover">Close</button>
          </div>
          ${!hasPos ? `<div class="slide-track" data-slide-act="cover:${st.state === 'open' ? 'close_cover' : 'open_cover'}"><span class="slide-track-lbl">${st.state === 'open' ? 'Drag to close' : 'Drag to open'}</span><div class="slide-knob">→</div></div>` : ''}
        </div>`;
    } else if (domain === 'lock' && st) {
      const unlocked = ['unlocked', 'open', 'opening'].includes(st.state);
      const canOpen = (Number(st.attributes.supported_features || 0) & 1) !== 0;
      const stateLbl = { locked: 'Locked', unlocked: 'Unlocked', open: 'Open', opening: 'Opening…', locking: 'Locking…', unlocking: 'Unlocking…', jammed: 'Jammed' }[st.state] || st.state;
      body = `
        <div class="center-col" style="width:100%;">
          <div class="big-val">${this._esc(stateLbl)}</div>
          <div class="slide-track ${unlocked ? 'unlocked' : ''}" data-slide-act="lock:${unlocked ? 'lock' : 'unlock'}">
            <span class="slide-track-lbl">${unlocked ? 'Drag to lock' : 'Drag to unlock'}</span>
            <div class="slide-knob">${unlocked ? '🔒' : '🔓'}</div>
          </div>
          ${canOpen ? `
            <div class="slide-track" data-slide-act="lock:open">
              <span class="slide-track-lbl">Drag to open (latch)</span>
              <div class="slide-knob" style="background:#0a84ff;color:#fff;">🚪</div>
            </div>` : ''}
        </div>`;
    } else if (domain === 'weather' && st) {
      const tEnt = tile.temp_entity ? this._hass.states[tile.temp_entity] : null;
      const temp = tEnt ? Number(tEnt.state).toFixed(1) : st.attributes.temperature;
      body = `
        <div class="center-col" style="width:100%;">
          <div class="big-val">${temp ?? '–'} °C</div>
          <div class="sub-lbl">${this._esc(st.state)}</div>
          <div class="stat-grid">
            <div class="stat-box"><span>Humidity</span><b>${st.attributes.humidity ?? '–'}%</b></div>
            <div class="stat-box"><span>Wind</span><b>${st.attributes.wind_speed ?? '–'} km/h</b></div>
            <div class="stat-box"><span>Pressure</span><b>${st.attributes.pressure ?? '–'} hPa</b></div>
          </div>
          <div class="seg-ctrl" style="width:100%;margin-top:8px;">
            <button type="button" class="seg-btn active" data-wfc-type="daily">Daily</button>
            <button type="button" class="seg-btn" data-wfc-type="hourly">Hourly</button>
          </div>
          <div class="weather-fc" data-weather-fc="${this._esc(tile.entity)}"><div class="sub-lbl">Loading forecast…</div></div>
        </div>`;
    } else if (domain === 'fan' && st) {
      const isOn = st.state === 'on';
      const feat = Number(st.attributes.supported_features || 0);
      const hasSpeed = (feat & 1) !== 0;
      const hasPreset = (feat & 8) !== 0;
      const pct = hasSpeed && isOn ? Math.round(Number(st.attributes.percentage ?? 0)) : 0;
      const step = Number(st.attributes.percentage_step || 1);
      const presets = hasPreset && Array.isArray(st.attributes.preset_modes) ? st.attributes.preset_modes : [];
      const curPreset = hasPreset ? (st.attributes.preset_mode || '') : '';
      const valText = !isOn ? 'Off' : (hasSpeed && pct ? `${pct}%` : (curPreset || 'On'));

      const devId = this._hass.entities?.[tile.entity]?.device_id;
      const selects = devId ? Object.entries(this._hass.entities || {})
        .filter(([eid, re]) => re.device_id === devId && !re.disabled_by && !re.hidden_by && eid.startsWith('select.') && this._hass.states[eid])
        .map(([eid]) => this._hass.states[eid]) : [];

      body = `
        <div class="center-col" style="width:100%;">
          <div class="big-val" data-fan-pct-lbl="1">${this._esc(valText)}</div>
          ${hasSpeed && curPreset ? `<div class="sub-lbl" data-fan-preset-lbl="1">${this._esc(curPreset)}</div>` : ''}
          <div class="btn-row" style="width:100%;margin:8px 0;">
            <button class="circle-btn ${isOn ? 'on' : ''}" data-toggle-eid="${tile.entity}" title="On/Off">⏻</button>
            ${hasSpeed ? `<input type="range" min="0" max="100" step="${step}" value="${pct}" class="apple-slider" style="flex:1;" data-fan-pct="${tile.entity}">` : ''}
          </div>
          ${presets.length ? `
            <div class="btn-row" style="margin-top:6px;">
              ${presets.map(p => `<button class="pill-action ${curPreset === p ? 'on' : ''}" data-fan-preset="${this._esc(p)}">${this._esc(p)}</button>`).join('')}
            </div>` : ''}
          ${selects.map(sel => {
        const opts = Array.isArray(sel.attributes?.options) ? sel.attributes.options : [];
        if (!opts.length) return '';
        const lbl = sel.attributes?.friendly_name || sel.entity_id.split('.')[1];
        return `
              <div class="sub-lbl" style="margin-top:8px;">${this._esc(lbl)}</div>
              <div class="btn-row">
                ${opts.map(o => `<button class="pill-action ${sel.state === o ? 'on' : ''}" data-fan-sel="${this._esc(sel.entity_id)}" data-fan-opt="${this._esc(o)}">${this._esc(o)}</button>`).join('')}
              </div>`;
      }).join('')}
        </div>`;
    } else if (domain === 'calendar' && st) {
      body = `<div class="center-col" style="width:100%;"><div data-modal-calendar="${this._esc(tile.entity)}" style="width:100%;min-height:320px;"><div class="sub-lbl">Loading dates…</div></div></div>`;
    } else {
      const res = this._evalTile(tile);
      const showHist = Boolean(tile.entity || (Array.isArray(tile.series) && tile.series.length));
      body = `
        <div class="center-col" style="width:100%;">
          <div class="big-val">${this._esc(res.sub)}</div>
          <div class="btn-row">
            ${domain === 'switch' ? `<button class="pill-action ${res.active ? 'on' : ''}" data-toggle-eid="${tile.entity}">${res.active ? 'Turn off' : 'Turn on'}</button>` : ''}
            ${tile.tap_action?.navigation_path ? `<button class="pill-action on" data-go-nav="1">Open</button>` : ''}
          </div>
          ${showHist ? `<div class="hist-wrap" data-modal-hist="${this._esc(tile.entity || '')}" data-hist-attr="${this._esc(tile.attribute || '')}" style="width:100%;margin-top:8px;"></div>` : ''}
        </div>`;
    }

    if (this._modalTab === 'control' && tile.entity && this._hass) {
      const reg = this._hass.entities || {};
      const devId = reg[tile.entity]?.device_id;
      if (devId) {
        const pClasses = new Set(['power', 'energy', 'voltage', 'current', 'apparent_power', 'power_factor']);
        const pSensors = Object.entries(reg)
          .filter(([eid, re]) => eid !== tile.entity && eid.startsWith('sensor.') && re.device_id === devId && !re.disabled_by && !re.hidden_by && this._hass.states[eid])
          .filter(([eid, re]) => {
            const s = this._hass.states[eid];
            const dc = s.attributes?.device_class || re.device_class || re.original_device_class || '';
            return pClasses.has(dc) || /power|energy|watt|kwh|voltage|current|leistung|verbrauch/i.test(eid);
          })
          .map(([eid]) => this._hass.states[eid]);
        if (pSensors.length) {
          body += `
            <details class="vac-details" style="margin-top:12px;">
              <summary>
                <span>⚡ Power & Energy (${pSensors.length})</span>
                <ha-icon icon="mdi:chevron-down" style="--mdc-icon-size:16px;opacity:0.7;"></ha-icon>
              </summary>
              <div class="rich-attrs" style="margin-top:8px;">
                ${pSensors.map(ps => `<div class="attr-row"><span>${this._esc(ps.attributes?.friendly_name || ps.entity_id)}</span><b>${this._esc(this._formatState(ps))}</b></div>`).join('')}
              </div>
            </details>`;
        }
      }
    }

    const modalTabs = (schedEntity || tile.entity) ? `
      <div class="modal-tabs">
        <button class="mtab ${this._modalTab === 'control' ? 'active' : ''}" data-mtab="control" title="Controls"><ha-icon icon="mdi:tune-variant" style="--mdc-icon-size:18px;"></ha-icon></button>
        ${schedEntity ? `<button class="mtab ${this._modalTab === 'scheduler' ? 'active' : ''}" data-mtab="scheduler" title="Scheduler"><ha-icon icon="mdi:chart-timeline-variant" style="--mdc-icon-size:18px;"></ha-icon></button>` : ''}
        ${tile.entity ? `<button class="mtab ${this._modalTab === 'logbook' ? 'active' : ''}" data-mtab="logbook" title="History"><ha-icon icon="mdi:history" style="--mdc-icon-size:18px;"></ha-icon></button>` : ''}
        ${tile.entity ? `<button class="mtab ${this._modalTab === 'notify' ? 'active' : ''}" data-mtab="notify" title="Notification"><ha-icon icon="mdi:bell-outline" style="--mdc-icon-size:18px;"></ha-icon></button>` : ''}
        <button class="mtab ${this._modalTab === 'auto' ? 'active' : ''}" data-mtab="auto" title="Automations">
          <ha-icon icon="mdi:lightning-bolt" style="--mdc-icon-size:18px;"></ha-icon>
        </button>
      </div>` : '';

    modal.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme} ${wasOpen ? '' : 'is-opening'}">
        <div class="sheet-grabber"></div>
        <div class="modal-hdr">
          <div class="modal-title">${this._esc(tile.name)}</div>
          <div style="display:flex;gap:6px;">
            ${tile.entity ? `<button class="modal-close" data-more-info="1" title="HA Details">⋯</button>` : ''}
            <button class="modal-close" data-close="1">✕</button>
          </div>
        </div>
        ${modalTabs}
        ${body}
      </div>`;

    modal.addEventListener('click', ev => { if (ev.target === modal) this._closeModal(); });
    modal.querySelector('[data-close]')?.addEventListener('click', () => this._closeModal());
    modal.querySelector('[data-more-info]')?.addEventListener('click', () => { const e = tile.entity; this._closeModal(); this._fire('hass-more-info', { entityId: e }); });
    modal.querySelector('[data-go-nav]')?.addEventListener('click', () => { this._closeModal(); this._runAction(tile.tap_action, tile.entity); });
    modal.querySelector('[data-group-toggle]')?.addEventListener('click', () => this._guardAction(tile, () => this._toggleTile(tile)));

    const gBriSl = modal.querySelector('[data-group-bri]');
    if (gBriSl) {
      let gSnap = null, gStartAvg = 0;
      const refreshSnap = () => {
        const info = this._getGroupBrightnessInfo(tile.entities);
        gSnap = info.snap;
        gStartAvg = info.avg;
      };
      const ensureSnap = () => { if (!gSnap) refreshSnap(); };
      gBriSl.addEventListener('pointerdown', refreshSnap);
      gBriSl.addEventListener('keydown', ensureSnap);
      gBriSl.addEventListener('input', () => {
        ensureSnap();
        const target = Number(gBriSl.value);
        const lbl = modal.querySelector('[data-group-bri-lbl]');
        if (lbl) lbl.textContent = target > 0 ? `${target}%` : 'Off';
        for (const c of this._calcProportionalBrightness(gSnap, gStartAvg, target)) {
          const sl = modal.querySelector(`[data-bri-eid="${c.eid}"]`);
          if (sl) sl.value = c.pct;
          const sub = modal.querySelector(`[data-sub-eid="${c.eid}"]`);
          if (sub) sub.textContent = c.pct > 0 ? `${c.pct}%` : 'Off';
        }
      });
      gBriSl.addEventListener('change', () => {
        ensureSnap();
        this._applyProportionalBrightness(gSnap, gStartAvg, Number(gBriSl.value));
        gSnap = null;
      });
    }

    modal.querySelectorAll('[data-toggle-eid]').forEach(b => b.addEventListener('click', () => this._guardAction(tile, () => this._toggleEntity(b.dataset.toggleEid))));
    const notifyHost = modal.querySelector('[data-modal-notify]');
    if (notifyHost) this._mountNotifyWizard(notifyHost, notifyHost.dataset.modalNotify);
    modal.querySelectorAll('[data-mtab]').forEach(b => b.addEventListener('click', () => {
      this._modalTab = b.dataset.mtab;
      this._renderModal();
    }));
    modal.querySelector('[data-group-cw-btn]')?.addEventListener('click', e => {
      e.stopPropagation();
      const host = modal.querySelector('[data-group-cw-host]');
      if (!host) return;
      const open = host.style.display === 'none';
      host.style.display = open ? 'block' : 'none';
      if (open && !host.dataset.mounted) {
        host.dataset.mounted = '1';
        this._mountGroupColorWheel(host, tile.entities);
      }
    });
    modal.querySelectorAll('[data-open-color]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      this._openColorPicker(b.dataset.openColor, b.dataset.hasRgb === '1', b.dataset.hasCt === '1');
    }));
    modal.querySelector('[data-save-group-scene]')?.addEventListener('click', () => {
      this._openSaveGroupSceneModal(tile);
    });
    modal.querySelectorAll('[data-modal-scene]').forEach(btn => {
      const sid = btn.dataset.modalScene;
      btn.addEventListener('click', () => this._activateScene(sid));
      btn.addEventListener('contextmenu', e => {
        e.preventDefault();
        this._openSceneModal(sid);
      });
    });

    modal.querySelectorAll('[data-modal-auto]').forEach(chk => chk.addEventListener('change', () => {
      this._call('automation', chk.checked ? 'turn_on' : 'turn_off', { entity_id: chk.dataset.modalAuto });
    }));
    modal.querySelectorAll('[data-auto-run]').forEach(b => b.addEventListener('click', () => {
      this._haptic('light');
      this._call('automation', 'trigger', { entity_id: b.dataset.autoRun });
      this._toast('Automation triggered');
    }));
    modal.querySelectorAll('[data-auto-ed]').forEach(b => b.addEventListener('click', () => {
      modal.remove();
      this._navigate(`/config/automation/edit/${b.dataset.autoEd}`);
    }));
    modal.querySelector('[data-auto-new]')?.addEventListener('click', () => {
      modal.remove();
      this._navigate('/config/automation/edit/new');
    });

    modal.querySelector('[data-fan-pct]')?.addEventListener('input', ev => {
      const lbl = modal.querySelector('[data-fan-pct-lbl]');
      const v = Number(ev.target.value);
      if (lbl) lbl.textContent = v > 0 ? `${v}%` : 'Off';
    });
    modal.querySelector('[data-fan-pct]')?.addEventListener('change', ev => {
      const v = Number(ev.target.value);
      v <= 0
        ? this._call('fan', 'turn_off', { entity_id: tile.entity })
        : this._call('fan', 'set_percentage', { entity_id: tile.entity, percentage: v });
    });
    modal.querySelectorAll('[data-fan-preset]').forEach(b => b.addEventListener('click', () => {
      this._call('fan', 'set_preset_mode', { entity_id: tile.entity, preset_mode: b.dataset.fanPreset });
    }));
    modal.querySelectorAll('[data-fan-sel]').forEach(b => b.addEventListener('click', () => {
      this._call('select', 'select_option', { entity_id: b.dataset.fanSel, option: b.dataset.fanOpt });
    }));

    const schedBox = modal.querySelector('[data-modal-sched]');
    if (schedBox) this._mountSchedulerTab(schedBox, schedBox.dataset.modalSched);

    modal.querySelectorAll('[data-info-eid]').forEach(b => b.addEventListener('click', () => {
      const e = b.dataset.infoEid;
      this._closeModal();
      this._fire('hass-more-info', { entityId: e });
    }));

    const trashBox = modal.querySelector('[data-modal-trash]');
    if (trashBox) {
      const cals = Array.isArray(tile.calendars) && tile.calendars.length ? tile.calendars : (tile.entity ? [tile.entity] : []);
      this._fetchTrashCalendars(cals).then(evs => {
        if (!trashBox.isConnected) return;
        trashBox.innerHTML = evs.length ? evs.map(e => {
          const dStr = e.date.toLocaleDateString(this._i18nLocale, { weekday: 'short', day: '2-digit', month: '2-digit' });
          const rel = e.days === 0 ? 'Today' : (e.days === 1 ? 'Tomorrow' : this._t('in {days} days', { days: e.days }));
          return `<div class="trash-row"><div><b>${this._esc(e.summary)}</b><div class="sub-lbl" style="font-size:11px;">${this._esc(dStr)}</div></div><b>${this._esc(rel)}</b></div>`;
        }).join('') : '<div class="sub-lbl">No events in the next 14 days</div>';
      });
    }

    const eHist = modal.querySelector('[data-modal-energy-hist]');
    if (eHist) {
      const eSeries = [tile.solar_entity, tile.home_entity, tile.grid_entity, tile.battery_entity].filter(Boolean).map(e => ({ entity: e }));
      if (eSeries.length) this._renderHistoryGraph(eHist, eSeries, tile.hours_to_show || 12);
    }

    const wFcBox = modal.querySelector('[data-weather-fc]');
    if (wFcBox) {
      const loadFc = async (fcType = 'daily') => {
        wFcBox.innerHTML = '<div class="sub-lbl">Loading forecast…</div>';
        let list = [];
        try {
          const res = await this._hass.callWS({
            type: 'call_service',
            domain: 'weather',
            service: 'get_forecasts',
            service_data: { type: fcType },
            target: { entity_id: wFcBox.dataset.weatherFc },
            return_response: true
          });
          list = res?.response?.[wFcBox.dataset.weatherFc]?.forecast || [];
        } catch {
          list = this._hass.states[wFcBox.dataset.weatherFc]?.attributes?.forecast || [];
        }
        if (!wFcBox.isConnected) return;
        const icoMap = { sunny: 'mdi:weather-sunny', 'clear-night': 'mdi:weather-night', partlycloudy: 'mdi:weather-partly-cloudy', cloudy: 'mdi:weather-cloudy', rainy: 'mdi:weather-rainy', pouring: 'mdi:weather-pouring', snowy: 'mdi:weather-snowy', lightning: 'mdi:weather-lightning', 'lightning-rainy': 'mdi:weather-lightning-rainy', windy: 'mdi:weather-windy', fog: 'mdi:weather-fog' };
        wFcBox.innerHTML = list.length ? list.slice(0, 8).map(f => {
          const dt = f.datetime ? new Date(f.datetime) : null;
          const lbl = dt ? (fcType === 'hourly'
            ? dt.toLocaleTimeString(this._i18nLocale, { hour: '2-digit', minute: '2-digit' })
            : dt.toLocaleDateString(this._i18nLocale, { weekday: 'short', day: '2-digit', month: '2-digit' })) : '–';
          const ico = icoMap[f.condition] || 'mdi:weather-cloudy';
          const hi = f.temperature != null ? `${Math.round(Number(f.temperature))}°` : '–';
          const lo = f.templow != null ? ` / ${Math.round(Number(f.templow))}°` : '';
          const rain = f.precipitation_probability != null ? `💧 ${f.precipitation_probability}%` : (f.precipitation ? `💧 ${f.precipitation} mm` : '');
          return `<div class="weather-fc-row"><span>${this._esc(lbl)}</span><ha-icon icon="${ico}" style="--mdc-icon-size:18px;"></ha-icon><span class="sub-lbl">${this._esc(rain)}</span><b>${hi}${lo}</b></div>`;
        }).join('') : '<div class="sub-lbl">No forecast available</div>';
      };
      loadFc('daily');
      modal.querySelectorAll('[data-wfc-type]').forEach(b => b.addEventListener('click', () => {
        modal.querySelectorAll('[data-wfc-type]').forEach(x => x.classList.toggle('active', x === b));
        loadFc(b.dataset.wfcType);
      }));
    }

    const mapBox = modal.querySelector('[data-modal-map]');
    if (mapBox) {
      const eid = mapBox.dataset.modalMap;
      const curH = Number(this._userPrefs?.mapHours?.[eid] ?? tile.hours_to_show ?? 0);
      this._mountHaMap(mapBox, eid, true, curH);
      modal.querySelectorAll('[data-map-hours]').forEach(b => b.addEventListener('click', () => {
        const h = Number(b.dataset.mapHours);
        if (!this._userPrefs.mapHours) this._userPrefs.mapHours = {};
        this._userPrefs.mapHours[eid] = h;
        this._saveUserSettings();
        modal.querySelectorAll('[data-map-hours]').forEach(x => x.classList.toggle('active', x === b));
        this._mountHaMap(mapBox, eid, true, h);
        this._updateStates();
      }));
    }

    this._bindNativeRemote(modal, tile);

    const mHist = modal.querySelector('[data-modal-hist]');
    if (mHist) {
      const sList = Array.isArray(tile.series) && tile.series.length
        ? tile.series
        : (mHist.dataset.modalHist ? [{ entity: mHist.dataset.modalHist, attribute: mHist.dataset.histAttr || undefined }] : []);
      if (sList.length) this._renderHistoryGraph(mHist, sList, tile.hours_to_show || 24);
    }
    const gHist = modal.querySelector('[data-modal-group-hist]');
    if (gHist && Array.isArray(tile.entities)) {
      const sList = tile.entities.filter(e => e.startsWith('sensor.')).map(e => ({ entity: e }));
      if (sList.length) this._renderHistoryGraph(gHist, sList, tile.hours_to_show || 24);
    }

    const logBox = modal.querySelector('[data-modal-log]');
    if (logBox) {
      this._fetchLogbook(logBox.dataset.modalLog).then(items => {
        if (!logBox.isConnected) return;
        logBox.innerHTML = items.length ? items.slice(0, 20).map(ev => `<div class="log-row"><span><b>${this._esc(ev.state || ev.message || 'Event')}</b></span><span class="sub-lbl">${new Date(ev.when).toLocaleTimeString(this._i18nLocale, { hour: '2-digit', minute: '2-digit' })}</span></div>`).join('') : '<div class="sub-lbl">No entries in the last 24h.</div>';
      });
    }

    this._bindSheetSwipe(modal.querySelector('.modal-sheet'), () => this._closeModal());

    const vs = modal.querySelector('[data-vslider-eid]');
    if (vs) {
      const eid = vs.dataset.vsliderEid, fill = vs.querySelector('.v-slider-fill'), lbl = modal.querySelector(`[data-sub-eid="${eid}"]`);
      let lastSend = 0;
      const applyY = (y, commit) => {
        const r = vs.getBoundingClientRect(), pct = Math.max(0, Math.min(100, Math.round((1 - (y - r.top) / r.height) * 100)));
        fill.style.height = pct + '%'; if (lbl) lbl.textContent = pct > 0 ? pct + '%' : 'Off';
        const now = Date.now();
        if (commit || now - lastSend >= 120) {
          lastSend = now;
          pct <= 0 ? this._call('light', 'turn_off', { entity_id: eid }) : this._call('light', 'turn_on', { entity_id: eid, brightness_pct: pct });
        }
      };
      vs.addEventListener('pointerdown', ev => {
        vs.dataset.dragging = '1'; vs.setPointerCapture(ev.pointerId); applyY(ev.clientY, false);
        const mv = e => applyY(e.clientY, false), up = e => { delete vs.dataset.dragging; applyY(e.clientY, true); vs.removeEventListener('pointermove', mv); vs.removeEventListener('pointerup', up); };
        vs.addEventListener('pointermove', mv); vs.addEventListener('pointerup', up);
      });
    }

    const cvs = modal.querySelector('[data-cov-vslider]');
    if (cvs) {
      const eid = cvs.dataset.covVslider, fill = cvs.querySelector('.v-slider-fill'), lbl = modal.querySelector('[data-cov-pos-lbl]');
      const applyY = (y, commit) => {
        const r = cvs.getBoundingClientRect(), pct = Math.max(0, Math.min(100, Math.round((1 - (y - r.top) / r.height) * 100)));
        fill.style.height = pct + '%'; if (lbl) lbl.textContent = pct + '%';
        if (commit) this._guardAction(tile, () => this._call('cover', 'set_cover_position', { entity_id: eid, position: pct }));
      };
      cvs.addEventListener('pointerdown', ev => {
        cvs.dataset.dragging = '1'; cvs.setPointerCapture(ev.pointerId); applyY(ev.clientY, false);
        const mv = e => applyY(e.clientY, false), up = e => { delete cvs.dataset.dragging; applyY(e.clientY, true); cvs.removeEventListener('pointermove', mv); cvs.removeEventListener('pointerup', up); };
        cvs.addEventListener('pointermove', mv); cvs.addEventListener('pointerup', up);
      });
    }
    modal.querySelector('[data-cov-tilt]')?.addEventListener('change', ev => {
      this._call('cover', 'set_cover_tilt_position', { entity_id: ev.target.dataset.covTilt, tilt_position: Number(ev.target.value) });
    });

    const dial = modal.querySelector('[data-climate-dial]');
    if (dial) {
      const minT = Number(dial.dataset.min), maxT = Number(dial.dataset.max);
      this._drawClimateDial(dial, Number(dial.dataset.val), dial.dataset.cur !== '' ? Number(dial.dataset.cur) : null);
      const valFromPt = (x, y) => {
        const r = dial.getBoundingClientRect();
        let deg = (Math.atan2(y - (r.top + r.height / 2), x - (r.left + r.width / 2)) * 180 / Math.PI + 360) % 360;
        let rel = (deg - 150 + 360) % 360;
        if (rel > 240) rel = rel > 300 ? 0 : 240;
        const frac = Math.max(0, Math.min(1, rel / 240));
        return Math.round((minT + frac * (maxT - minT)) * 2) / 2;
      };
      dial.addEventListener('pointerdown', ev => {
        dial.dataset.dragging = '1'; dial.setPointerCapture(ev.pointerId);
        let curV = valFromPt(ev.clientX, ev.clientY);
        this._drawClimateDial(dial, curV, dial.dataset.cur !== '' ? Number(dial.dataset.cur) : null);
        const mv = e => { curV = valFromPt(e.clientX, e.clientY); this._drawClimateDial(dial, curV, dial.dataset.cur !== '' ? Number(dial.dataset.cur) : null); };
        const up = () => {
          delete dial.dataset.dragging;
          this._haptic('light');
          this._call('climate', 'set_temperature', { entity_id: tile.entity, temperature: curV });
          dial.removeEventListener('pointermove', mv); dial.removeEventListener('pointerup', up);
        };
        dial.addEventListener('pointermove', mv); dial.addEventListener('pointerup', up);
      });
    }

    modal.querySelectorAll('[data-slide-act]').forEach(track => {
      const knob = track.querySelector('.slide-knob');
      if (!knob) return;
      knob.addEventListener('pointerdown', ev => {
        knob.setPointerCapture(ev.pointerId);
        const startX = ev.clientX, maxDx = track.clientWidth - knob.offsetWidth - 8;
        let dx = 0;
        const mv = e => { dx = Math.max(0, Math.min(maxDx, e.clientX - startX)); knob.style.transform = `translateX(${dx}px)`; };
        const up = () => {
          knob.removeEventListener('pointermove', mv); knob.removeEventListener('pointerup', up);
          knob.style.transform = '';
          if (dx >= maxDx * 0.78) {
            const [dom, svc] = track.dataset.slideAct.split(':');
            this._haptic('success');
            if (tile.pin) this._openPinModal(tile, () => this._call(dom, svc, { entity_id: tile.entity }));
            else this._call(dom, svc, { entity_id: tile.entity });
          }
        };
        knob.addEventListener('pointermove', mv); knob.addEventListener('pointerup', up);
      });
    });

    const selSegs = new Set();
    const cleanSelBtn = modal.querySelector('[data-vac-clean-sel]');
    modal.querySelectorAll('[data-vac-seg]').forEach(b => b.addEventListener('click', () => {
      const sid = Number(b.dataset.vacSeg);
      selSegs.has(sid) ? selSegs.delete(sid) : selSegs.add(sid);
      b.classList.toggle('sel', selSegs.has(sid));
      if (cleanSelBtn) {
        cleanSelBtn.style.display = selSegs.size ? 'inline-block' : 'none';
        cleanSelBtn.textContent = this._t(selSegs.size === 1 ? 'Vacuum {count} room' : 'Vacuum {count} rooms', { count: selSegs.size });
      }
    }));
    cleanSelBtn?.addEventListener('click', () => {
      this._cleanVacuumRooms(tile.entity, [...selSegs]);
      this._closeModal();
    });
    this._bindZoomableImg(modal.querySelector('[data-zoom-wrap]'));
    modal.querySelectorAll('[data-reset-cons]').forEach(b => b.addEventListener('click', () => {
      if (!confirm(this._t('Are you sure you want to reset the {name} consumable?', { name: b.dataset.resetCons }))) return;
      this._call('dreame_vacuum', 'vacuum_reset_consumable', { consumable: b.dataset.resetCons }, { entity_id: tile.entity });
      this._toast('Reset complete');
    }));

    modal.querySelectorAll('[data-bri-eid]').forEach(sl => sl.addEventListener('change', () => { const v = Number(sl.value); v <= 0 ? this._call('light', 'turn_off', { entity_id: sl.dataset.briEid }) : this._call('light', 'turn_on', { entity_id: sl.dataset.briEid, brightness_pct: v }); }));
    modal.querySelectorAll('[data-ct-eid]').forEach(sl => sl.addEventListener('change', () => { this._stopDynForLights?.([sl.dataset.ctEid]); this._call('light', 'turn_on', { entity_id: sl.dataset.ctEid, color_temp_kelvin: Number(sl.value) }); }));
    modal.querySelectorAll('[data-rgb-eid]').forEach(inp => inp.addEventListener('change', () => { this._stopDynForLights?.([inp.dataset.rgbEid]); this._call('light', 'turn_on', { entity_id: inp.dataset.rgbEid, rgb_color: this._hexToRgb(inp.value) }); }));
    modal.querySelectorAll('[data-preset-rgb]').forEach(b => b.addEventListener('click', () => { this._stopDynForLights?.([b.dataset.eid]); this._call('light', 'turn_on', { entity_id: b.dataset.eid, rgb_color: this._hexToRgb(b.dataset.presetRgb) }); }));
    modal.querySelectorAll('[data-temp-delta]').forEach(b => b.addEventListener('click', () => { const curT = Number(this._hass.states[tile.entity]?.attributes?.temperature ?? 20); this._call('climate', 'set_temperature', { entity_id: tile.entity, temperature: Math.round((curT + Number(b.dataset.tempDelta)) * 2) / 2 }); }));
    modal.querySelector('[data-temp-slider]')?.addEventListener('change', ev => this._call('climate', 'set_temperature', { entity_id: tile.entity, temperature: Number(ev.target.value) }));
    modal.querySelectorAll('[data-hvac-mode]').forEach(b => b.addEventListener('click', () => this._call('climate', 'set_hvac_mode', { entity_id: tile.entity, hvac_mode: b.dataset.hvacMode })));
    modal.querySelector('[data-toggle-cpresets]')?.addEventListener('click', ev => {
      const box = modal.querySelector('[data-cpresets-box]');
      if (!box) return;
      const open = box.style.display === 'none';
      box.style.display = open ? 'flex' : 'none';
      ev.currentTarget.classList.toggle('on', open);
    });
    modal.querySelector('[data-save-climate-presets]')?.addEventListener('click', () => {
      const presets = {};
      for (const input of modal.querySelectorAll('[data-climate-preset-value]')) {
        if (!input.value) continue;
        if (!input.checkValidity()) { input.reportValidity(); return; }
        presets[input.dataset.climatePresetValue] = Number(input.value);
      }
      if (!this._userPrefs.climatePresets) this._userPrefs.climatePresets = {};
      if (Object.keys(presets).length) this._userPrefs.climatePresets[tile.entity] = presets;
      else delete this._userPrefs.climatePresets[tile.entity];
      this._saveUserSettings();
      this._toast('Climate presets saved');
      this._renderModal();
    });
    modal.querySelectorAll('[data-climate-preset]').forEach(b => b.addEventListener('click', async () => {
      const preset = this._userPrefs.climatePresets?.[tile.entity]?.[b.dataset.climatePreset];
      if (!Number.isFinite(Number(preset))) return;
      try {
        await this._hass.callService('climate', 'set_temperature', { entity_id: tile.entity, temperature: Number(preset) });
        this._toast(this._t('{preset} set to {temperature} °C', { preset: b.closest('.f-row')?.querySelector('label')?.textContent.split(' · ')[0] || 'Preset', temperature: Number(preset).toFixed(1) }));
      } catch (err) {
        this._toast(this._t('Could not set preset: {error}', { error: err.message || err }), true);
      }
    }));
    if (this._modalMediaTimer) { clearInterval(this._modalMediaTimer); this._modalMediaTimer = null; }
    if (domain === 'media_player') {
      this._refreshMediaEntity(tile.entity, 'open', 0);
      this._refreshMediaEntity(tile.entity, 'probe', 3500);
      this._modalMediaTimer = setInterval(() => {
        if (!modal.isConnected) { clearInterval(this._modalMediaTimer); this._modalMediaTimer = null; return; }
        this._tickMediaModal(modal, tile.entity);
      }, 1000);
    }
    modal.querySelectorAll('[data-mp]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.mp;
      this._haptic('light');
      this._call('media_player', act, { entity_id: tile.entity });
      if (act === 'media_play_pause') {
        const ico = b.querySelector('ha-icon');
        const wasPlaying = ico?.getAttribute('icon') === 'mdi:pause';
        if (ico) ico.setAttribute('icon', wasPlaying ? 'mdi:play' : 'mdi:pause');
        const rec = this._mediaTrackMap?.[tile.entity];
        if (rec) {
          const curMt = this._getMediaTiming(this._hass.states[tile.entity]);
          rec.pos = Math.floor(curMt.pos);
          rec.baseTs = Date.now();
          rec.moving = !wasPlaying;
          if (wasPlaying) rec.manualPauseAt = Date.now();
        }
      }
      this._refreshMediaEntity(tile.entity, 'action', 900);
    }));
    modal.querySelector('[data-vol-eid]')?.addEventListener('change', ev => this._call('media_player', 'volume_set', { entity_id: tile.entity, volume_level: Number(ev.target.value) / 100 }));
    modal.querySelector('[data-source-eid]')?.addEventListener('change', ev => this._call('media_player', 'select_source', { entity_id: tile.entity, source: ev.target.value }));
    const mpSeek = modal.querySelector('[data-mp-seek]');
    if (mpSeek) {
      const fmtT = s => { const n = Math.max(0, Math.floor(Number(s) || 0)); return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };
      mpSeek.addEventListener('pointerdown', () => { mpSeek.dataset.dragging = '1'; });
      mpSeek.addEventListener('input', () => {
        mpSeek.dataset.dragging = '1';
        const pEl = modal.querySelector('[data-mp-pos]');
        if (pEl) pEl.textContent = fmtT(mpSeek.value);
      });
      mpSeek.addEventListener('change', () => {
        delete mpSeek.dataset.dragging;
        this._call('media_player', 'media_seek', { entity_id: tile.entity, seek_position: Number(mpSeek.value) });
        this._refreshMediaEntity(tile.entity, 'action', 900);
      });
    }
    modal.querySelector('[data-mp-shuffle]')?.addEventListener('click', () => {
      const cur = Boolean(this._hass.states[tile.entity]?.attributes?.shuffle);
      this._call('media_player', 'shuffle_set', { entity_id: tile.entity, shuffle: !cur });
    });
    modal.querySelector('[data-mp-repeat]')?.addEventListener('click', () => {
      const cur = this._hass.states[tile.entity]?.attributes?.repeat || 'off';
      const next = cur === 'off' ? 'all' : (cur === 'all' ? 'one' : 'off');
      this._call('media_player', 'repeat_set', { entity_id: tile.entity, repeat: next });
    });

    modal.querySelectorAll('[data-vac]').forEach(b => b.addEventListener('click', () => this._call('vacuum', b.dataset.vac, { entity_id: tile.entity })));
    modal.querySelectorAll('[data-mower]').forEach(b => b.addEventListener('click', () => this._call('lawn_mower', b.dataset.mower, { entity_id: tile.entity })));
    modal.querySelectorAll('[data-cov]').forEach(b => b.addEventListener('click', () => this._guardAction(tile, () => this._call('cover', b.dataset.cov, { entity_id: tile.entity }))));

    this.shadowRoot.appendChild(modal);
  },

  _mountNotifyWizard(container, entityId) {
    if (!container || !entityId || !this._hass) return;
    const dom = entityId.split('.')[0];
    const st = this._hass.states[entityId];
    const friendly = st?.attributes?.friendly_name || entityId;
    const mainSvc = this._getUserMainDevice();
    const userName = this._hass.user?.name || 'User';
    const userPerson = this._getUserPersonEntity();
    const curAttrs = st?.attributes ? Object.keys(st.attributes).sort() : [];

    const state = {
      step: 1,
      attr: dom === 'climate' ? 'current_temperature' : '',
      op: dom === 'climate' ? 'below' : 'eq',
      val: dom === 'climate' ? '20' : (dom === 'cover' ? 'open' : (dom === 'lock' ? 'unlocked' : 'on')),
      forSec: 0,
      title: friendly,
      msg: '',
      urgent: false,
      pres: 'any'
    };

    const defaultMsg = () => {
      const sym = state.op === 'below' ? '<' : (state.op === 'above' ? '>' : (state.op === 'neq' ? '!=' : '='));
      return `${friendly}: ${state.attr || 'Status'} ${sym} ${state.val}`;
    };

    const render = () => {
      const stepHdr = `
        <div class="seg-ctrl" style="margin-bottom:12px;">
          <button type="button" class="seg-btn ${state.step === 1 ? 'active' : ''}" data-nw-step="1">1. Auslöser</button>
          <button type="button" class="seg-btn ${state.step === 2 ? 'active' : ''}" data-nw-step="2">2. Message</button>
        </div>`;

      if (state.step === 1) {
        container.innerHTML = `
          ${stepHdr}
          <div class="form-grid">
            <div class="modal-row">
              <div class="modal-row-name">${this._esc(friendly)}</div>
              <div class="modal-row-sub">📱 ${this._t('Recipient: notify.{service}', { service: this._esc(mainSvc) })}</div>
            </div>
            <div class="f-lbl">Attribute (blank = primary state)
              <input class="f-in" id="nw-attr" type="search" autocomplete="off" value="${this._esc(state.attr)}" placeholder="Search attributes…">
              <div class="wiz-fb-list" id="nw-attr-list" style="display:none;"></div>
            </div>
            <div class="f-lbl">Condition
              <div class="seg-ctrl" id="nw-op">
                <button type="button" class="seg-btn ${state.op === 'eq' ? 'active' : ''}" data-op="eq">Equals (=)</button>
                <button type="button" class="seg-btn ${state.op === 'neq' ? 'active' : ''}" data-op="neq">Is not (!=)</button>
                <button type="button" class="seg-btn ${state.op === 'below' ? 'active' : ''}" data-op="below">Below (&lt;)</button>
                <button type="button" class="seg-btn ${state.op === 'above' ? 'active' : ''}" data-op="above">Above (&gt;)</button>
              </div>
            </div>
            <div class="f-row">
              <label class="f-lbl" style="flex:1;">Value
                <input class="f-in" id="nw-val" list="nw-val-dl" value="${this._esc(state.val)}" placeholder="e.g. on, open, 20">
                <datalist id="nw-val-dl">${this._getNotifyValueSuggestions(entityId, state.attr).map(v => `<option value="${this._esc(v)}">`).join('')}</datalist>
              </label>
              <label class="f-lbl" style="width:105px;">Duration (sec)
                <input type="number" min="0" class="f-in" id="nw-for" value="${this._esc(state.forSec)}">
              </label>
            </div>
            <div class="btn-row" style="margin-top:8px;">
              <button type="button" class="pill-action on" style="flex:1;" data-nw-next="1">Next →</button>
            </div>
          </div>`;

        const attrInp = container.querySelector('#nw-attr');
        const attrList = container.querySelector('#nw-attr-list');
        if (attrInp && attrList) {
          const attrsObj = st?.attributes || {};
          const renderAttrList = q => {
            const low = q.trim().toLowerCase();
            const hits = curAttrs.filter(a => !low || a.toLowerCase().includes(low));
            const items = [
              ...(!low ? [`<button type="button" class="wiz-fb-item" data-pick-nw-attr=""><span>Primary state</span><small>${this._esc(st?.state ?? '–')}</small></button>`] : []),
              ...hits.map(a => {
                const raw = attrsObj[a];
                const preview = typeof raw === 'object' && raw !== null ? JSON.stringify(raw).slice(0, 48) : String(raw ?? '–');
                return `<button type="button" class="wiz-fb-item" data-pick-nw-attr="${this._esc(a)}"><span>${this._esc(a)}</span><small>${this._esc(preview)}</small></button>`;
              })
            ];
            attrList.style.display = items.length ? 'flex' : 'none';
            attrList.innerHTML = items.join('');
            const syncNwVals = () => {
              const vdl = container.querySelector('#nw-val-dl');
              if (vdl) vdl.innerHTML = this._getNotifyValueSuggestions(entityId, state.attr).map(v => `<option value="${this._esc(v)}">`).join('');
            };
            attrList.querySelectorAll('[data-pick-nw-attr]').forEach(b => b.addEventListener('click', () => {
              state.attr = b.dataset.pickNwAttr;
              attrInp.value = state.attr;
              attrList.style.display = 'none';
              syncNwVals();
            }));
          };
          attrInp.addEventListener('focus', () => renderAttrList(attrInp.value));
          attrInp.addEventListener('input', () => {
            state.attr = attrInp.value.trim();
            renderAttrList(attrInp.value);
            const vdl = container.querySelector('#nw-val-dl');
            if (vdl) vdl.innerHTML = this._getNotifyValueSuggestions(entityId, state.attr).map(v => `<option value="${this._esc(v)}">`).join('');
          });
        }

        container.querySelectorAll('#nw-op .seg-btn').forEach(b => b.addEventListener('click', () => {
          state.op = b.dataset.op;
          container.querySelectorAll('#nw-op .seg-btn').forEach(x => x.classList.toggle('active', x === b));
        }));
        const syncStep1 = () => {
          state.attr = container.querySelector('#nw-attr')?.value.trim() || '';
          state.val = container.querySelector('#nw-val')?.value.trim() || '';
          state.forSec = Number(container.querySelector('#nw-for')?.value || 0);
        };
        container.querySelector('[data-nw-next]')?.addEventListener('click', () => {
          syncStep1();
          if (!state.val) { this._toast('Please enter a value', true); return; }
          if (!state.msg) state.msg = defaultMsg();
          state.step = 2;
          render();
        });
        container.querySelectorAll('[data-nw-step]').forEach(b => b.addEventListener('click', () => {
          syncStep1();
          state.step = Number(b.dataset.nwStep);
          if (state.step === 2 && !state.msg) state.msg = defaultMsg();
          render();
        }));
        return;
      }

      container.innerHTML = `
        ${stepHdr}
        <div class="form-grid">
          <label class="f-lbl">Titel
            <input class="f-in" id="nw-title" value="${this._esc(state.title)}">
          </label>
          <label class="f-lbl">Message
            <input class="f-in" id="nw-msg" value="${this._esc(state.msg || defaultMsg())}">
          </label>
          <label class="ios-row">
            <span style="color:#ff6961;font-weight:600;">🚨 Urgent (bypass silent/Focus)</span>
            <input type="checkbox" class="ios-chk danger" id="nw-urgent" ${state.urgent ? 'checked' : ''}>
          </label>
          ${userPerson ? `
            <div class="f-lbl">Presence
              <div class="seg-ctrl" id="nw-pres">
                <button type="button" class="seg-btn ${state.pres === 'any' ? 'active' : ''}" data-p="any">Always</button>
                <button type="button" class="seg-btn ${state.pres === 'home' ? 'active' : ''}" data-p="home">Home</button>
                <button type="button" class="seg-btn ${state.pres === 'not_home' ? 'active' : ''}" data-p="not_home">Away</button>
              </div>
            </div>` : ''}
          <div class="btn-row" style="margin-top:8px;">
            <button type="button" class="pill-action" data-nw-back="1">← Back</button>
            <button type="button" class="pill-action" data-nw-test="1">Test</button>
            <button type="button" class="pill-action on" style="flex:1;" data-nw-save="1">Save</button>
          </div>
        </div>`;

      const syncStep2 = () => {
        state.title = container.querySelector('#nw-title')?.value.trim() || friendly;
        state.msg = container.querySelector('#nw-msg')?.value.trim() || defaultMsg();
        state.urgent = Boolean(container.querySelector('#nw-urgent')?.checked);
      };

      container.querySelectorAll('#nw-pres .seg-btn').forEach(b => b.addEventListener('click', () => {
        state.pres = b.dataset.p;
        container.querySelectorAll('#nw-pres .seg-btn').forEach(x => x.classList.toggle('active', x === b));
      }));
      container.querySelector('[data-nw-back]')?.addEventListener('click', () => { syncStep2(); state.step = 1; render(); });
      container.querySelectorAll('[data-nw-step]').forEach(b => b.addEventListener('click', () => { syncStep2(); state.step = Number(b.dataset.nwStep); render(); }));

      container.querySelector('[data-nw-test]')?.addEventListener('click', () => {
        syncStep2();
        this._call('notify', mainSvc, this._urgentPayload(state.title, state.msg, state.urgent, entityId));
        this._toast(this._t('Test to notify.{service}', { service: mainSvc }));
      });

      container.querySelector('[data-nw-save]')?.addEventListener('click', async () => {
        syncStep2();
        if (!state.val) { this._toast('Value missing (step 1)', true); return; }
        const id = `ahgc_notify_${this._userId.slice(0, 8)}_${Date.now()}`;
        if (!Array.isArray(this._userPrefs.notifyIds)) this._userPrefs.notifyIds = [];
        if (!this._userPrefs.notifyIds.includes(id)) this._userPrefs.notifyIds.push(id);
        this._saveUserSettings();

        if (!this._hass?.user?.is_admin && this._hass?.states?.['input_text.ahgc_notify_rules']) {
          await this._saveProxyNotifyRule({ id, uid: this._userId, e: entityId, a: state.attr, op: state.op, to: state.val, s: mainSvc, t: state.title, m: state.msg, u: state.urgent ? 1 : 0, p: state.pres });
          return;
        }

        let triggerObj;
        if (state.op === 'below' || state.op === 'above') {
          const num = Number(state.val);
          if (Number.isNaN(num)) { this._toast('Value must be a number', true); return; }
          triggerObj = { platform: 'numeric_state', entity_id: entityId, [state.op]: num };
        } else if (state.op === 'neq') {
          triggerObj = { platform: 'state', entity_id: entityId, not_to: state.val };
        } else {
          triggerObj = { platform: 'state', entity_id: entityId, to: state.val };
        }
        if (state.attr) triggerObj.attribute = state.attr;
        if (state.forSec > 0) triggerObj.for = { seconds: state.forSec };

        const conditions = [];
        if (userPerson && (state.pres === 'home' || state.pres === 'not_home')) {
          conditions.push({ condition: 'state', entity_id: userPerson, state: state.pres });
        }

        const opSym = state.op === 'below' ? '<' : (state.op === 'above' ? '>' : (state.op === 'neq' ? '!=' : '='));
        const prefix = state.urgent ? '🚨' : '🔔';
        await this._saveAutomationConfig(id, {
          id,
          alias: `${prefix} [${userName}] ${state.title} (${state.attr ? state.attr + ' ' : ''}${opSym} ${state.val})`,
          description: `AHGC_NOTIFY:${this._userId}:${entityId}`,
          mode: 'single',
          trigger: [triggerObj],
          condition: conditions,
          action: [{ action: `notify.${mainSvc}`, data: this._urgentPayload(state.title, state.msg, state.urgent, entityId) }]
        });
      });
    };

    render();
  },

  _updateModalStates() {
    const modal = this.shadowRoot.querySelector('.modal-backdrop');
    if (!modal || !this._activeModalTile || !this._hass) return;
    const schedCard = modal.querySelector('universal-scheduler-card');
    if (schedCard) { schedCard.hass = this._hass; return; }
    const mapCard = modal.querySelector('hui-map-card');
    if (mapCard) { mapCard.hass = this._hass; return; }
    modal.querySelectorAll('[data-rem-slider]').forEach(sl => {
      if (document.activeElement === sl) return;
      const eid = sl.dataset.remSlider, kind = sl.dataset.remKind, unit = sl.dataset.remUnit || '';
      const s = this._hass.states[eid];
      if (!s) return;
      let v = 0;
      if (kind === 'volume') v = Math.round((s.attributes?.volume_level ?? 0) * 100);
      else if (kind === 'light') v = s.state === 'on' ? Math.round(((s.attributes?.brightness ?? 255) / 255) * 100) : 0;
      else if (kind === 'fan') v = s.state === 'on' ? Math.round(Number(s.attributes?.percentage ?? 0)) : 0;
      else if (kind === 'cover') v = Math.round(Number(s.attributes?.current_position ?? (s.state === 'open' ? 100 : 0)));
      else if (kind === 'number') v = Number(s.state || 0);
      const min = Number(sl.min || 0), max = Number(sl.max || 100);
      sl.value = v;
      sl.style.setProperty('--val', `${((v - min) / Math.max(1, max - min)) * 100}%`);
      const lbl = modal.querySelector(`[data-rem-sl-lbl="${eid}"]`);
      if (lbl) lbl.textContent = (v === 0 && kind === 'light') ? 'Off' : `${v}${unit}`;
    });
    const tile = this._activeModalTile, st = tile.entity ? this._hass.states[tile.entity] : null;
    if (tile.entity?.startsWith('light.') && st) {
      const vs = modal.querySelector('[data-vslider-eid]');
      if (vs && !vs.dataset.dragging) {
        const isOn = st.state === 'on', bri = isOn ? Math.round(((st.attributes.brightness ?? 255) / 255) * 100) : 0;
        const fill = vs.querySelector('.v-slider-fill');
        if (fill) fill.style.height = `${bri}%`;
        const lbl = modal.querySelector(`[data-sub-eid="${tile.entity}"]`);
        if (lbl) lbl.textContent = isOn ? `${bri}%` : 'Off';
      }
    }
    if (tile.entity?.startsWith('cover.') && st) {
      const cvs = modal.querySelector('[data-cov-vslider]');
      if (cvs && !cvs.dataset.dragging && st.attributes.current_position != null) {
        const pos = Math.round(Number(st.attributes.current_position));
        const fill = cvs.querySelector('.v-slider-fill');
        if (fill) fill.style.height = `${pos}%`;
        const lbl = modal.querySelector('[data-cov-pos-lbl]');
        if (lbl) lbl.textContent = `${pos}%`;
      }
    }
    if (tile.entity?.startsWith('climate.') && st) {
      const dial = modal.querySelector('[data-climate-dial]');
      if (dial && !dial.dataset.dragging && st.attributes.temperature !== undefined) {
        this._drawClimateDial(dial, Number(st.attributes.temperature), st.attributes.current_temperature ?? null);
      }
      modal.querySelectorAll('[data-hvac-mode]').forEach(b => b.classList.toggle('on', b.dataset.hvacMode === st.state));
    }
    if (tile.widget_type === 'energy_flow') {
      const mEn = modal.querySelector('[data-modal-energy]');
      if (mEn) this._patchEnergyFlowSvg(mEn, tile);
    }
    if (tile.entity?.startsWith('vacuum.')) {
      const camId = this._getVacuumMapCamera(tile);
      const pic = camId ? this._hass.states[camId]?.attributes?.entity_picture : null;
      const zImg = modal.querySelector('[data-zoom-wrap] img');
      if (pic && zImg) this._swapImgSmooth(zImg, pic);
    }
    if (tile.entity?.startsWith('media_player.') && st) {
      const mst = this._resolveMediaState(tile.entity) || st;
      const a = { ...(st.attributes || {}), ...(mst.attributes || {}) };
      const fresh = this._hasFreshMedia(mst, tile);
      const pic = fresh ? (a.entity_picture_local || a.entity_picture || '') : '';
      const artWrap = modal.querySelector('[data-mp-art-wrap]'), artImg = modal.querySelector('[data-mp-art]');
      if (artWrap && artImg) {
        artWrap.style.display = pic ? '' : 'none';
        if (pic && artImg.getAttribute('src') !== pic) artImg.src = pic;
      }
      const tEl = modal.querySelector('[data-mp-title]');
      const appLbl = this._formatAppName(a.app_name || a.app_id || a.source || '');
      if (tEl) tEl.textContent = fresh ? (a.media_title || appLbl || mst.state) : (mst.state === 'on' ? (appLbl || 'On') : mst.state);
      const aEl = modal.querySelector('[data-mp-artist]');
      if (aEl) {
        const artist = fresh ? [a.media_artist, a.media_album_name].filter(Boolean).join(' · ') : '';
        aEl.textContent = artist;
        aEl.style.display = artist ? '' : 'none';
      }
      const isPlaying = mst.state === 'playing' || mst.state === 'buffering';
      const pp = modal.querySelector('[data-mp-pp]');
      if (pp) {
        pp.title = isPlaying ? 'Pause' : 'Abspielen';
        const ico = pp.querySelector('ha-icon');
        if (ico) ico.setAttribute('icon', isPlaying ? 'mdi:pause' : 'mdi:play');
      }
      const shBtn = modal.querySelector('[data-mp-shuffle]');
      if (shBtn) shBtn.classList.toggle('on', Boolean(a.shuffle));
      const rpBtn = modal.querySelector('[data-mp-repeat]');
      if (rpBtn) {
        const rm = a.repeat || 'off';
        rpBtn.classList.toggle('on', rm !== 'off');
        rpBtn.querySelector('ha-icon')?.setAttribute('icon', rm === 'one' ? 'mdi:repeat-once' : 'mdi:repeat');
      }
      const volSl = modal.querySelector('[data-vol-eid]');
      if (volSl && document.activeElement !== volSl) volSl.value = Math.round((a.volume_level ?? 0) * 100);
      this._tickMediaModal(modal, tile.entity);
    }
    if (tile.entity?.startsWith('fan.') && st) {
      const isOn = st.state === 'on';
      const feat = Number(st.attributes.supported_features || 0);
      const hasSpeed = (feat & 1) !== 0;
      const hasPreset = (feat & 8) !== 0;
      const pct = hasSpeed && isOn ? Math.round(Number(st.attributes.percentage ?? 0)) : 0;
      const curPreset = hasPreset ? (st.attributes.preset_mode || '') : '';
      const sl = modal.querySelector('[data-fan-pct]');
      if (sl && document.activeElement !== sl) sl.value = pct;
      const lbl = modal.querySelector('[data-fan-pct-lbl]');
      if (lbl) lbl.textContent = !isOn ? 'Off' : (hasSpeed && pct ? `${pct}%` : (curPreset || 'On'));
      const pLbl = modal.querySelector('[data-fan-preset-lbl]');
      if (pLbl) pLbl.textContent = curPreset;
      modal.querySelectorAll('[data-fan-preset]').forEach(b => b.classList.toggle('on', b.dataset.fanPreset === curPreset));
      modal.querySelectorAll('[data-fan-sel]').forEach(b => {
        b.classList.toggle('on', this._hass.states[b.dataset.fanSel]?.state === b.dataset.fanOpt);
      });
    }
    const gBriSl = modal.querySelector('[data-group-bri]');
    if (gBriSl && Array.isArray(tile.entities)) {
      const gb = this._getGroupBrightnessInfo(tile.entities);
      if (document.activeElement !== gBriSl) gBriSl.value = gb.avg;
      const gLbl = modal.querySelector('[data-group-bri-lbl]');
      if (gLbl) gLbl.textContent = gb.avg > 0 ? `${gb.avg}%` : 'Off';
    }
    modal.querySelectorAll('[data-modal-scene]').forEach(btn => {
      const sc = this._hass.states[btn.dataset.modalScene];
      const act = Boolean(sc && this._isSceneActive(sc));
      btn.classList.toggle('active', act);
      const orb = btn.querySelector('.hue-orb');
      if (orb && btn.dataset.modalScene.startsWith('script.ahgc_dyn_')) orb.classList.toggle('is-running', act);
    });
    modal.querySelectorAll('[data-toggle-eid]').forEach(b => b.classList.toggle('on', ['on', 'open', 'unlocked'].includes(this._hass.states[b.dataset.toggleEid]?.state)));
    modal.querySelectorAll('[data-bri-eid]').forEach(sl => {
      const s = this._hass.states[sl.dataset.briEid], isOn = s?.state === 'on', bri = isOn ? Math.round(((s?.attributes?.brightness ?? 255) / 255) * 100) : 0;
      if (document.activeElement !== sl) sl.value = bri;
      const sub = modal.querySelector(`[data-sub-eid="${sl.dataset.briEid}"]`);
      if (sub) sub.textContent = isOn ? `${bri}%` : 'Off';
    });
  },

  _bindZoomableImg(wrap) {
    if (!wrap) return;
    const img = wrap.querySelector('img');
    if (!img) return;
    let scale = 1, tx = 0, ty = 0;
    const ptrs = new Map();
    let startDist = 0, startScale = 1, dragStart = null;

    const apply = () => {
      if (scale <= 1) { scale = 1; tx = 0; ty = 0; }
      const maxX = (wrap.clientWidth * (scale - 1)) / 2;
      const maxY = (wrap.clientHeight * (scale - 1)) / 2;
      tx = Math.max(-maxX, Math.min(maxX, tx));
      ty = Math.max(-maxY, Math.min(maxY, ty));
      img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    };

    wrap.addEventListener('wheel', e => {
      e.preventDefault();
      scale = Math.max(1, Math.min(5, scale * (e.deltaY < 0 ? 1.2 : 0.83)));
      apply();
    }, { passive: false });

    wrap.addEventListener('dblclick', () => {
      scale = scale > 1.2 ? 1 : 2.5;
      apply();
    });

    wrap.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      wrap.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1 && scale > 1) {
        dragStart = { x: e.clientX - tx, y: e.clientY - ty };
        wrap.classList.add('grabbing');
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        startDist = Math.hypot(a.x - b.x, a.y - b.y);
        startScale = scale;
        dragStart = null;
      }
    });

    wrap.addEventListener('pointermove', e => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 2 && startDist > 0) {
        const [a, b] = [...ptrs.values()];
        scale = Math.max(1, Math.min(5, startScale * (Math.hypot(a.x - b.x, a.y - b.y) / startDist)));
        apply();
      } else if (ptrs.size === 1 && dragStart && scale > 1) {
        tx = e.clientX - dragStart.x;
        ty = e.clientY - dragStart.y;
        apply();
      }
    });

    const endPtr = e => {
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) startDist = 0;
      if (ptrs.size === 0) { dragStart = null; wrap.classList.remove('grabbing'); }
    };
    wrap.addEventListener('pointerup', endPtr);
    wrap.addEventListener('pointercancel', endPtr);

    wrap.querySelector('[data-z="in"]')?.addEventListener('click', () => { scale = Math.min(5, scale * 1.4); apply(); });
    wrap.querySelector('[data-z="out"]')?.addEventListener('click', () => { scale = Math.max(1, scale / 1.4); apply(); });
    wrap.querySelector('[data-z="reset"]')?.addEventListener('click', () => { scale = 1; apply(); });
    wrap.querySelector('[data-z="full"]')?.addEventListener('click', () => this._openImageLightbox(img.src, wrap.dataset.zoomTitle || 'Map'));
  },

  _openImageLightbox(src, title = 'Map') {
    this.shadowRoot.querySelector('.img-lightbox')?.remove();
    const lb = document.createElement('div');
    lb.className = 'img-lightbox';
    lb.innerHTML = `
      <div class="modal-hdr" style="color:#fff;">
        <div class="modal-title">${this._esc(title)}</div>
        <button class="modal-close" data-close-lb="1" style="color:#fff;">✕</button>
      </div>
      <div class="map-zoom-wrap">
        <img src="${this._esc(src)}" alt="${this._esc(title)}">
        <div class="map-zoom-ctrls">
          <button class="map-zbtn" data-z="in">+</button>
          <button class="map-zbtn" data-z="out">−</button>
          <button class="map-zbtn" data-z="reset">1:1</button>
        </div>
      </div>`;
    lb.querySelector('[data-close-lb]')?.addEventListener('click', () => lb.remove());
    this.shadowRoot.appendChild(lb);
    this._bindZoomableImg(lb.querySelector('.map-zoom-wrap'));
  },

  _hsvToRgb(h, s, v) {
    const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else[r, g, b] = [c, 0, x];
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  },

  _rgbToHex([r, g, b]) {
    return '#' + [r, g, b].map(x => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('');
  },

  _kelvinToCss(k) {
    const t = Math.max(0, Math.min(1, (k - 2000) / 4500));
    if (t < 0.5) {
      const f = t * 2;
      return `rgb(255,${Math.round(155 + 89 * f)},${Math.round(61 + 163 * f)})`;
    }
    const f = (t - 0.5) * 2;
    return `rgb(${Math.round(255 - 48 * f)},${Math.round(244 - 20 * f)},${Math.round(224 + 31 * f)})`;
  },

  _mountGroupColorWheel(host, entities = []) {
    if (!host || !this._hass) return;
    const expanded = [];
    const seenEids = new Set();
    for (const e of (entities || [])) {
      if (!e.startsWith('light.') || !this._hass.states[e]) continue;
      const members = this._hass.states[e]?.attributes?.entity_id;
      if (Array.isArray(members) && members.some(m => m.startsWith('light.'))) {
        for (const m of members) {
          if (m.startsWith('light.') && this._hass.states[m] && !seenEids.has(m)) {
            seenEids.add(m);
            expanded.push(m);
          }
        }
      } else if (!seenEids.has(e)) {
        seenEids.add(e);
        expanded.push(e);
      }
    }
    const lights = expanded.map(eid => {
      const st = this._hass.states[eid];
      if (!st || st.state === 'unavailable') return null;
      const modes = st.attributes?.supported_color_modes || [];
      const hasRgb = modes.some(m => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'].includes(m));
      const hasCt = modes.includes('color_temp');
      if (!hasRgb && !hasCt) return null;
      return {
        eid,
        name: st.attributes?.friendly_name || eid.split('.')[1],
        hasRgb,
        hasCt,
        minK: st.attributes?.min_color_temp_kelvin || 2200,
        maxK: st.attributes?.max_color_temp_kelvin || 6500
      };
    }).filter(Boolean);
    const anyRgb = lights.some(l => l.hasRgb), anyCt = lights.some(l => l.hasCt);
    if (!anyRgb && !anyCt) return;
    let mode = anyRgb ? 'rgb' : 'ct';

    const initials = name => {
      const parts = name.trim().split(/\s+/);
      return (parts.length >= 2 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
    };

    const render = () => {
      const activeLights = lights.filter(l => (mode === 'rgb' ? l.hasRgb : l.hasCt));
      const minK = Math.min(...activeLights.map(l => l.minK));
      const maxK = Math.max(...activeLights.map(l => l.maxK));
      const rad = 100;

      host.innerHTML = `
        <div style="text-align:center;">
          ${anyRgb && anyCt ? `
            <div class="seg-ctrl" style="margin-bottom:8px;">
              <button type="button" class="seg-btn ${mode === 'rgb' ? 'active' : ''}" data-gcw-m="rgb">Color</button>
              <button type="button" class="seg-btn ${mode === 'ct' ? 'active' : ''}" data-gcw-m="ct">Temperature</button>
            </div>` : ''}
          <div class="cw-wheel ${mode}" data-gcw-wheel="1" style="width:${rad * 2}px;height:${rad * 2}px;margin:4px auto;">
            ${activeLights.map(l => `<div class="cw-pin" data-gcw-pin="${this._esc(l.eid)}" title="${this._esc(l.name)}">${this._esc(initials(l.name))}</div>`).join('')}
          </div>
          <div class="sub-lbl" data-gcw-lbl="1" style="font-size:11px;min-height:15px;">Drag a pin for one · drag an area for all</div>
        </div>`;

      host.querySelectorAll('[data-gcw-m]').forEach(b => b.addEventListener('click', () => { mode = b.dataset.gcwM; render(); }));
      const wheel = host.querySelector('[data-gcw-wheel]');
      const lbl = host.querySelector('[data-gcw-lbl]');

      const placePins = () => {
        activeLights.forEach((l, idx) => {
          const pin = wheel.querySelector(`[data-gcw-pin="${l.eid}"]`);
          const st = this._hass.states[l.eid];
          if (!pin || !st) return;
          pin.classList.toggle('off', st.state !== 'on');
          if (mode === 'rgb') {
            const rgb = Array.isArray(st.attributes?.rgb_color) ? st.attributes.rgb_color : [255, 220, 150];
            const [r0, g0, b0] = rgb.map(v => v / 255);
            const mx = Math.max(r0, g0, b0), mn = Math.min(r0, g0, b0), d = mx - mn;
            let h = 0;
            if (d > 0) {
              if (mx === r0) h = 60 * (((g0 - b0) / d) % 6);
              else if (mx === g0) h = 60 * ((b0 - r0) / d + 2);
              else h = 60 * ((r0 - g0) / d + 4);
            }
            if (h < 0) h += 360;
            const sat = mx === 0 ? 0 : d / mx;
            const ang = h * Math.PI / 180;
            pin.style.left = `${rad + Math.cos(ang) * sat * (rad - 12)}px`;
            pin.style.top = `${rad + Math.sin(ang) * sat * (rad - 12)}px`;
            pin.style.background = `rgb(${rgb.join(',')})`;
          } else {
            const k = Number(st.attributes?.color_temp_kelvin || 3200);
            const frac = Math.max(0, Math.min(1, (maxK - k) / Math.max(1, maxK - minK)));
            const spread = Math.min(28, (rad * 1.4) / Math.max(1, activeLights.length));
            pin.style.left = `${rad + (idx - (activeLights.length - 1) / 2) * spread}px`;
            pin.style.top = `${12 + frac * (rad * 2 - 24)}px`;
            pin.style.background = this._kelvinToCss(k);
          }
        });
      };
      placePins();

      const calcAt = (clientX, clientY) => {
        const r = wheel.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2, R = r.width / 2;
        let dx = clientX - cx, dy = clientY - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > R - 10) { dx = (dx / dist) * (R - 10); dy = (dy / dist) * (R - 10); }
        const x = R + dx, y = R + dy;
        if (mode === 'rgb') {
          const deg = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
          const sat = Math.min(1, dist / Math.max(1, R - 10));
          const rgb = this._hsvToRgb(deg, sat, 1);
          return { x, y, rgb, css: `rgb(${rgb.join(',')})` };
        }
        const frac = Math.max(0, Math.min(1, (R + dy) / (R * 2)));
        const k = Math.round(maxK - frac * (maxK - minK));
        return { x, y, k, css: this._kelvinToCss(k) };
      };

      const startDrag = (e, targetLights, activePin = null) => {
        e.stopPropagation();
        const capEl = activePin || wheel;
        try { capEl.setPointerCapture(e.pointerId); } catch { }
        if (activePin) activePin.classList.add('active');
        let lastSend = 0;
        const apply = (cx, cy, commit) => {
          const pt = calcAt(cx, cy);
          const now = Date.now(), send = commit || (now - lastSend >= 120);
          if (send) lastSend = now;
          targetLights.forEach(l => {
            const p = wheel.querySelector(`[data-gcw-pin="${l.eid}"]`);
            if (p) { p.style.left = `${pt.x}px`; p.style.top = `${pt.y}px`; p.style.background = pt.css; p.classList.remove('off'); }
            if (send) {
              this._stopDynForLights?.([l.eid]);
              if (mode === 'rgb') this._call('light', 'turn_on', { entity_id: l.eid, rgb_color: pt.rgb });
              else this._call('light', 'turn_on', { entity_id: l.eid, color_temp_kelvin: Math.max(l.minK, Math.min(l.maxK, pt.k)) });
            }
          });
          if (lbl) lbl.textContent = `${targetLights.length === 1 ? targetLights[0].name : 'All'}${mode === 'ct' ? ` · ${pt.k} K` : ''}`;
        };
        apply(e.clientX, e.clientY, false);
        const mv = ev => apply(ev.clientX, ev.clientY, false);
        const up = ev => {
          apply(ev.clientX, ev.clientY, true);
          if (activePin) activePin.classList.remove('active');
          capEl.removeEventListener('pointermove', mv);
          capEl.removeEventListener('pointerup', up);
        };
        capEl.addEventListener('pointermove', mv);
        capEl.addEventListener('pointerup', up);
      };

      wheel.querySelectorAll('[data-gcw-pin]').forEach(pin => {
        const l = activeLights.find(x => x.eid === pin.dataset.gcwPin);
        if (l) pin.addEventListener('pointerdown', e => startDrag(e, [l], pin));
      });
      wheel.addEventListener('pointerdown', e => {
        if (e.target.closest('[data-gcw-pin]')) return;
        startDrag(e, activeLights, null);
      });
    };
    render();
  },

  _openColorPicker(eid, hasRgb = true, hasCt = true) {
    this.shadowRoot.querySelector('.cw-backdrop')?.remove();
    const st = this._hass?.states[eid];
    const minK = st?.attributes?.min_color_temp_kelvin || 2200;
    const maxK = st?.attributes?.max_color_temp_kelvin || 6500;
    let mode = hasRgb ? 'rgb' : 'ct';
    let curRgb = Array.isArray(st?.attributes?.rgb_color) ? st.attributes.rgb_color : [255, 207, 112];
    let curCt = Number(st?.attributes?.color_temp_kelvin || 3200);

    if (!this._prefs.colorPresets) {
      this._prefs.colorPresets = {
        rgb: ['#ffcf70', '#fff4e0', '#d8e8ff', '#ff453a', '#30d158', '#0a84ff', '#bf5af2'],
        ct: [2200, 2700, 3200, 4000, 5000, 6500]
      };
    }

    const bg = document.createElement('div');
    bg.className = 'modal-backdrop cw-backdrop';
    bg.style.zIndex = '99999';

    const render = () => {
      const list = this._prefs.colorPresets[mode] || [];
      bg.innerHTML = `
        <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:310px;text-align:center;">
          <div class="modal-hdr">
            <div class="modal-title">${this._esc(st?.attributes?.friendly_name || eid)}</div>
            <button class="modal-close" data-cw-close="1">✕</button>
          </div>
          ${hasRgb && hasCt ? `
            <div class="seg-ctrl" style="margin-bottom:8px;">
              <button class="seg-btn ${mode === 'rgb' ? 'active' : ''}" data-cw-mode="rgb">Color</button>
              <button class="seg-btn ${mode === 'ct' ? 'active' : ''}" data-cw-mode="ct">Temperature</button>
            </div>` : ''}
          <div class="cw-wheel ${mode}" id="cw-wheel"><div class="cw-thumb" id="cw-thumb"></div></div>
          <div class="swatches" style="justify-content:center;margin-top:8px;">
            ${list.map((v, i) => mode === 'rgb'
        ? `<button class="swatch" style="background:${v}" data-cw-idx="${i}" data-cw-rgb="${v}" title="Hold to delete"></button>`
        : `<button class="swatch" style="background:${this._kelvinToCss(v)}" data-cw-idx="${i}" data-cw-k="${v}" title="${this._t('{value} K (hold to delete)', { value: v })}"></button>`
      ).join('')}
            <button class="swatch add" data-cw-add="1" title="Save current color">+</button>
          </div>
        </div>`;

      bg.querySelector('[data-cw-close]')?.addEventListener('click', () => bg.remove());
      bg.querySelectorAll('[data-cw-mode]').forEach(b => b.addEventListener('click', () => { mode = b.dataset.cwMode; render(); }));

      bg.querySelector('[data-cw-add]')?.addEventListener('click', () => {
        const val = mode === 'rgb' ? this._rgbToHex(curRgb) : Math.round(curCt);
        if (!this._prefs.colorPresets[mode].includes(val)) {
          this._prefs.colorPresets[mode].push(val);
          this._savePrefs();
          this._haptic('light');
          this._toast('Color saved');
          render();
        }
      });

      bg.querySelectorAll('.swatch[data-cw-idx]').forEach(b => {
        let lpTimer = null, lpFired = false;
        const del = () => {
          lpFired = true;
          this._prefs.colorPresets[mode].splice(Number(b.dataset.cwIdx), 1);
          this._savePrefs();
          this._haptic('warning');
          this._toast('Color removed');
          render();
        };
        let sx = 0, sy = 0;
        b.addEventListener('pointerdown', e => {
          if (e.button === 2) return;
          sx = e.clientX; sy = e.clientY; lpFired = false;
          lpTimer = setTimeout(del, 550);
        });
        const cancel = () => clearTimeout(lpTimer);
        b.addEventListener('pointerup', cancel);
        b.addEventListener('pointerleave', cancel);
        b.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) cancel(); });
        b.addEventListener('contextmenu', e => { e.preventDefault(); cancel(); del(); });
        b.addEventListener('click', () => {
          if (lpFired) return;
          this._haptic('light');
          this._stopDynForLights?.([eid]);
          if (mode === 'rgb') {
            curRgb = this._hexToRgb(b.dataset.cwRgb);
            this._call('light', 'turn_on', { entity_id: eid, rgb_color: curRgb });
          } else {
            curCt = Number(b.dataset.cwK);
            this._call('light', 'turn_on', { entity_id: eid, color_temp_kelvin: curCt });
          }
        });
      });

      const wheel = bg.querySelector('#cw-wheel'), thumb = bg.querySelector('#cw-thumb');
      const radInit = 110;
      if (mode === 'rgb') {
        const [r0, g0, b0] = curRgb.map(v => v / 255);
        const mx = Math.max(r0, g0, b0), mn = Math.min(r0, g0, b0), d = mx - mn;
        let h = 0;
        if (d > 0) {
          if (mx === r0) h = 60 * (((g0 - b0) / d) % 6);
          else if (mx === g0) h = 60 * ((b0 - r0) / d + 2);
          else h = 60 * ((r0 - g0) / d + 4);
        }
        if (h < 0) h += 360;
        const sat = mx === 0 ? 0 : d / mx;
        const radAng = h * Math.PI / 180;
        thumb.style.left = `${radInit + Math.cos(radAng) * sat * radInit}px`;
        thumb.style.top = `${radInit + Math.sin(radAng) * sat * radInit}px`;
        thumb.style.background = `rgb(${curRgb.join(',')})`;
      } else {
        const frac = Math.max(0, Math.min(1, (maxK - curCt) / Math.max(1, maxK - minK)));
        thumb.style.left = `${radInit}px`;
        thumb.style.top = `${frac * radInit * 2}px`;
        thumb.style.background = this._kelvinToCss(curCt);
      }

      let lastColorSend = 0;
      const applyPt = (clientX, clientY, commit) => {
        const r = wheel.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2, rad = r.width / 2;
        let dx = clientX - cx, dy = clientY - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > rad) { dx = (dx / dist) * rad; dy = (dy / dist) * rad; }
        thumb.style.left = `${rad + dx}px`;
        thumb.style.top = `${rad + dy}px`;
        const now = Date.now(), send = commit || (now - lastColorSend >= 120);
        if (send) lastColorSend = now;

        if (mode === 'rgb') {
          const deg = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
          const sat = Math.min(1, dist / rad);
          curRgb = this._hsvToRgb(deg, sat, 1);
          thumb.style.background = `rgb(${curRgb.join(',')})`;
          if (send) { this._stopDynForLights?.([eid]); this._call('light', 'turn_on', { entity_id: eid, rgb_color: curRgb }); }
        } else {
          const frac = Math.max(0, Math.min(1, (rad + dy) / (rad * 2)));
          curCt = Math.round(maxK - frac * (maxK - minK));
          thumb.style.background = this._kelvinToCss(curCt);
          if (send) { this._stopDynForLights?.([eid]); this._call('light', 'turn_on', { entity_id: eid, color_temp_kelvin: curCt }); }
        }
      };

      wheel.addEventListener('pointerdown', e => {
        wheel.setPointerCapture(e.pointerId);
        applyPt(e.clientX, e.clientY, false);
        const mv = ev => applyPt(ev.clientX, ev.clientY, false);
        const up = ev => {
          applyPt(ev.clientX, ev.clientY, true);
          wheel.removeEventListener('pointermove', mv);
          wheel.removeEventListener('pointerup', up);
        };
        wheel.addEventListener('pointermove', mv);
        wheel.addEventListener('pointerup', up);
      });
    };

    bg.addEventListener('click', e => { if (e.target === bg) bg.remove(); });
    render();
    this.shadowRoot.appendChild(bg);
  },

  _openSaveGroupSceneModal(tile) {
    this.shadowRoot.querySelector('.sc-save-bg')?.remove();
    const bg = document.createElement('div');
    bg.className = 'modal-backdrop sc-save-bg';
    bg.style.zIndex = '99999';
    bg.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:340px;">
        <div class="modal-hdr">
          <div class="modal-title">✨ Save as scene</div>
          <button class="modal-close" data-close-sc="1">✕</button>
        </div>
        <div class="form-grid">
          <label class="f-lbl">Scene name
            <input class="f-in" id="sc-save-name" value="${this._esc(tile.name + ' Scene')}" placeholder="e.g. Evening Relax">
          </label>
          <div class="sub-lbl">${this._t('{count} entities will be saved with their current state.', { count: tile.entities.length })}</div>
          <div class="btn-row" style="margin-top:8px;">
            <button class="pill-action on" data-do-save-sc="1">Save</button>
          </div>
        </div>
      </div>`;

    bg.addEventListener('click', e => { if (e.target === bg) bg.remove(); });
    bg.querySelector('[data-close-sc]')?.addEventListener('click', () => bg.remove());
    bg.querySelector('[data-do-save-sc]')?.addEventListener('click', async () => {
      const name = bg.querySelector('#sc-save-name').value.trim();
      if (!name) return;
      const ok = await this._saveGroupAsScene(tile.entities, name);
      if (ok) bg.remove();
    });
    this.shadowRoot.appendChild(bg);
    bg.querySelector('#sc-save-name')?.focus();
  },

  async _saveGroupAsScene(entityIds, name, overrideBriPct = null, existingId = null) {
    if (!this._hass || !entityIds?.length) return false;
    const entities = {};
    for (const eid of entityIds) {
      const st = this._hass.states[eid];
      if (!st) continue;
      const entry = { state: st.state };
      if (st.state === 'on' && eid.startsWith('light.')) {
        const a = st.attributes || {};
        const modes = a.supported_color_modes || [];
        const hasRgb = modes.some(m => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'].includes(m));
        const hasCt = modes.includes('color_temp');
        const hasBri = this._isLightDimmable(eid);
        if (hasBri) {
          if (overrideBriPct != null) entry.brightness = Math.max(1, Math.min(255, Math.round((overrideBriPct / 100) * 255)));
          else if (a.brightness !== undefined) entry.brightness = a.brightness;
        }
        if (hasCt && a.color_temp_kelvin && (a.color_mode === 'color_temp' || !hasRgb)) {
          const minK = Number(a.min_color_temp_kelvin || 2200), maxK = Number(a.max_color_temp_kelvin || 6500);
          entry.color_temp_kelvin = Math.max(minK, Math.min(maxK, Number(a.color_temp_kelvin)));
        } else if (hasRgb) {
          if (Array.isArray(a.rgb_color)) entry.rgb_color = a.rgb_color;
          else if (Array.isArray(a.hs_color)) entry.hs_color = a.hs_color;
        }
      }
      entities[eid] = entry;
    }

    const id = existingId || `ahgc_scene_${Date.now()}`;
    try {
      await this._hass.callApi('POST', `config/scene/config/${id}`, { id, name, entities });
      this._haptic('success');
      this._toast(this._t('Scene "{name}" saved', { name }));
      setTimeout(() => this._render(), 700);
      return true;
    } catch (e) {
      this._toast(this._t('Error ({value})', { value: e?.status_code || this._t('Admin permissions required') }), true);
      return false;
    }
  },

  _drawClimateDial(wrap, val, curVal = null) {
    const minT = Number(wrap.dataset.min || 5), maxT = Number(wrap.dataset.max || 30);
    const cx = 110, cy = 110, R = 88, startDeg = 150, sweep = 240;
    const pt = deg => { const rad = deg * Math.PI / 180; return [cx + R * Math.cos(rad), cy + R * Math.sin(rad)]; };
    const arc = (a1, a2) => {
      const [x1, y1] = pt(a1), [x2, y2] = pt(a2);
      const large = (a2 - a1) > 180 ? 1 : 0;
      return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${R} ${R} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    };
    const frac = Math.max(0, Math.min(1, (val - minT) / Math.max(0.5, maxT - minT)));
    const endDeg = startDeg + frac * sweep;
    wrap.querySelector('[data-dial-bg]')?.setAttribute('d', arc(startDeg, startDeg + sweep));
    wrap.querySelector('[data-dial-fg]')?.setAttribute('d', frac > 0.01 ? arc(startDeg, endDeg) : '');
    const [kx, ky] = pt(endDeg);
    const knob = wrap.querySelector('[data-dial-knob]');
    if (knob) { knob.setAttribute('cx', kx.toFixed(1)); knob.setAttribute('cy', ky.toFixed(1)); }
    const curDot = wrap.querySelector('[data-dial-cur]');
    if (curDot && curVal !== null && !Number.isNaN(Number(curVal))) {
      const cf = Math.max(0, Math.min(1, (Number(curVal) - minT) / Math.max(0.5, maxT - minT)));
      const [cxp, cyp] = pt(startDeg + cf * sweep);
      curDot.setAttribute('cx', cxp.toFixed(1)); curDot.setAttribute('cy', cyp.toFixed(1));
      curDot.style.display = 'block';
    }
    const lbl = wrap.querySelector('[data-climate-target]');
    if (lbl) lbl.textContent = `${Number(val).toFixed(1)}°`;
  },

  _bindSheetSwipe(sheet, onClose) {
    if (!sheet || window.innerWidth > 600) return;
    let startY = 0, dy = 0, active = false;
    sheet.addEventListener('pointerdown', e => {
      if (sheet.scrollTop > 0 || e.target.closest('input, button, select, .v-slider-wrap, .dial-wrap, .slide-track, .map-zoom-wrap, .rem-touchpad')) return;
      startY = e.clientY; dy = 0; active = true;
    });
    sheet.addEventListener('pointermove', e => {
      if (!active) return;
      dy = Math.max(0, e.clientY - startY);
      if (dy > 6) { sheet.style.transition = 'none'; sheet.style.transform = `translateY(${dy}px)`; }
    });
    const end = () => {
      if (!active) return;
      active = false;
      sheet.style.transition = 'transform 0.2s ease';
      if (dy > 95) { sheet.style.transform = 'translateY(100%)'; setTimeout(onClose, 180); }
      else sheet.style.transform = '';
    };
    sheet.addEventListener('pointerup', end);
    sheet.addEventListener('pointercancel', end);
  },

  _openCameraStreamModal(cameraEntity) {
    const st = this._hass?.states[cameraEntity];
    if (!st) return;
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:560px;">
        <div class="sheet-grabber"></div>
        <div class="modal-hdr">
          <div class="modal-title">${this._esc(st.attributes?.friendly_name || cameraEntity)}</div>
          <div style="display:flex;gap:6px;">
            <button class="modal-close" data-cam-more="1" title="HA Details">⋯</button>
            <button class="modal-close" data-close="1">✕</button>
          </div>
        </div>
        <div class="cam-stream-box" data-cam-host="1"></div>
      </div>`;
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    modal.querySelector('[data-close]')?.addEventListener('click', () => modal.remove());
    modal.querySelector('[data-cam-more]')?.addEventListener('click', () => { modal.remove(); this._fire('hass-more-info', { entityId: cameraEntity }); });
    const host = modal.querySelector('[data-cam-host]');
    if (customElements.get('ha-camera-stream')) {
      const stream = document.createElement('ha-camera-stream');
      stream.hass = this._hass;
      stream.stateObj = st;
      stream.controls = true;
      stream.muted = true;
      host.appendChild(stream);
    } else {
      const pic = st.attributes?.entity_picture || '';
      host.innerHTML = `<img src="${pic}${pic.includes('?') ? '&' : '?'}t=${Date.now()}" style="width:100%;height:100%;object-fit:contain;">`;
    }
    this._bindSheetSwipe(modal.querySelector('.modal-sheet'), () => modal.remove());
    this.shadowRoot.appendChild(modal);
  },

  _refreshMediaEntity(entityId, key = 'open', delayMs = 0) {
    if (!this._hass || !entityId) return;
    if (!this._mediaRefreshMap) this._mediaRefreshMap = {};
    const mapKey = `${entityId}|${key}`;
    const cd = key === 'action' ? 800 : (key === 'open' || key === 'probe' ? 3000 : 12000);
    const now = Date.now();
    if (this._mediaRefreshMap[mapKey] && (now - this._mediaRefreshMap[mapKey]) < cd) return;
    this._mediaRefreshMap[mapKey] = now;
    const run = () => {
      if (!this._hass) return;
      const reg = this._hass.entities || {};
      const devId = reg[entityId]?.device_id;
      const targets = devId
        ? Object.keys(this._hass.states || {}).filter(eid =>
          eid.startsWith('media_player.') && !reg[eid]?.disabled_by && reg[eid]?.device_id === devId
        )
        : [entityId];
      if (!targets.includes(entityId)) targets.unshift(entityId);
      this._call('homeassistant', 'update_entity', { entity_id: targets });
    };
    if (delayMs > 0) setTimeout(run, delayMs);
    else run();
  },

  _tickMediaModal(modal, entityId) {
    const st = this._resolveMediaState(entityId);
    if (!modal || !st) return;
    const mt = this._getMediaTiming(st);
    const pp = modal.querySelector('[data-mp-pp]');
    if (pp) {
      const ico = pp.querySelector('ha-icon');
      const want = mt.playing ? 'mdi:pause' : 'mdi:play';
      if (ico && ico.getAttribute('icon') !== want) ico.setAttribute('icon', want);
    }
    const pw = modal.querySelector('[data-mp-prog-wrap]'), seek = modal.querySelector('[data-mp-seek]');
    if (!pw || !seek) return;
    pw.style.display = mt.dur > 0 ? '' : 'none';
    if (mt.dur > 0 && !seek.dataset.dragging) {
      const fmtT = s => { const n = Math.max(0, Math.floor(Number(s) || 0)); return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };
      seek.max = Math.max(1, Math.floor(mt.dur));
      seek.value = Math.floor(mt.pos);
      const pEl = modal.querySelector('[data-mp-pos]'), dEl = modal.querySelector('[data-mp-dur]');
      if (pEl) pEl.textContent = fmtT(mt.pos);
      if (dEl) dEl.textContent = fmtT(mt.dur);
    }
    if (mt.ended) {
      const tKey = `end_${st.attributes?.media_title || ''}_${st.attributes?.media_position_updated_at || ''}`;
      this._refreshMediaEntity(entityId, tKey, 600);
    }
  },

  _tickMedia() {
    if (!this._hass || !this._rendered) return;
    const modal = this.shadowRoot.querySelector('.modal-backdrop');
    if (modal && this._activeModalTile?.entity?.startsWith('media_player.')) {
      this._tickMediaModal(modal, this._activeModalTile.entity);
    }
    const tileMap = this._tileMap();
    this.shadowRoot.querySelectorAll('.tile').forEach(el => {
      const t = tileMap[el.dataset.itemId];
      if (!t?.entity?.startsWith('media_player.')) return;
      const st = this._resolveMediaState(t.entity);
      if (!st) return;
      const mt = this._getMediaTiming(st);
      if (!mt.playing) return;
      const bigProg = el.querySelector('[data-role="mp-tile-prog"]');
      const mProg = bigProg || el.querySelector('[data-role="media-prog"]');
      if (mProg && mt.pct != null) {
        mProg.classList.add('show');
        mProg.firstElementChild.style.width = `${mt.pct.toFixed(1)}%`;
      }
      const ppIco = el.querySelector('[data-q-mp="media_play_pause"] ha-icon');
      if (ppIco) {
        const want = mt.playing ? 'mdi:pause' : 'mdi:play';
        if (ppIco.getAttribute('icon') !== want) ppIco.setAttribute('icon', want);
      }
      if (mt.ended) {
        const tKey = `end_${st.attributes?.media_title || ''}_${st.attributes?.media_position_updated_at || ''}`;
        this._refreshMediaEntity(t.entity, tKey, 600);
      }
    });
  },
});