Object.assign(AppleHomeGridCard.prototype, {
  _translateVacError(raw) {
    if (!raw) return '';
    const s = String(raw).toLowerCase();
    const map = [
      [/no_water|clean_water.*empty|water_empty|low_water/, 'Fresh water empty'],
      [/dirty_water.*full|waste_water/, 'Dirty water full'],
      [/sensor|cliff|laser|lidar/, 'Clean sensors'],
      [/filter/, 'Clean/replace filter'],
      [/main_brush|brush_entangled/, 'Check main brush'],
      [/side_brush/, 'Check side brush'],
      [/mop|pad|washboard/, 'Check mop / washboard'],
      [/dust|bag|bin/, 'Dust bin / bag full'],
      [/stuck|trapped|wheel/, 'Stuck'],
      [/battery|charge/, 'Check battery / charging'],
      [/detergent/, 'Cleaning solution empty']
    ];
    for (const [rx, label] of map) if (rx.test(s)) return label;
    return String(raw).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  },

  _getVacuumDetails(tile) {
    const hass = this._hass;
    const eid = tile.entity;
    const st = hass?.states[eid];
    const prefix = eid ? eid.replace(/^vacuum\./, '') : '';
    const okVals = new Set(['no_error', 'no error', 'no_warning', 'no warning', 'none', 'ok', 'normal', 'false', 'off', '0', 'unknown', 'unavailable', '']);
    const waterOkVals = new Set([...okVals, 'no_water_left_dismiss', 'dismissed', 'installed', 'clear', 'full']);

    const reg = hass?.entities || {};
    const devId = reg[eid]?.device_id;
    const devSiblings = devId
      ? Object.entries(reg)
          .filter(([k, r]) => r.device_id === devId && !r.disabled_by && !r.hidden_by && hass?.states[k])
          .map(([k]) => k)
      : [];
    const findSibling = (explicit, domains, suffixes) => {
      if (explicit) return explicit;
      for (const d of domains) {
        for (const sfx of suffixes) {
          const exact = `${d}.${prefix}_${sfx}`;
          if (hass?.states[exact]) return exact;
          const hit = devSiblings.find(k => k.startsWith(`${d}.`) && (k.endsWith(`_${sfx}`) || reg[k]?.translation_key === sfx));
          if (hit) return hit;
        }
      }
      return null;
    };

    // Fehler- & Wasser-Sensoren automatisch über Device-Registry oder Präfix erkennen
    const errId = findSibling(tile.error_entity, ['sensor'], ['error', 'fault']);
    const waterId = findSibling(tile.water_entity, ['sensor', 'binary_sensor'], ['low_water_warning', 'water_shortage']);
    const roomId = findSibling(tile.room_entity, ['sensor'], ['current_room']);

    const errRaw = errId ? hass?.states[errId]?.state : null;
    const waterRaw = waterId ? hass?.states[waterId]?.state : null;
    const attrErr = st?.attributes?.error || st?.attributes?.error_description;
    const hasWaterWarn = Boolean(
      (waterRaw && !waterOkVals.has(String(waterRaw).trim().toLowerCase())) ||
      (tile.water_boolean && hass?.states[tile.water_boolean]?.state === 'on')
    );

    // Verbrauchsmaterialien automatisch finden
    const consDefs = [
      { key: 'filter', label: 'Filter', suffixes: ['filter_left'] },
      { key: 'mop_pad', label: 'Mop', suffixes: ['mop_pad_left'] },
      { key: 'sensor', label: 'Sensors', suffixes: ['sensor_dirty_left'] },
      { key: 'main_brush', label: 'Brush', suffixes: ['main_brush_left'] },
      { key: 'side_brush', label: 'Side brush', suffixes: ['side_brush_left'] },
      { key: 'detergent', label: 'Cleaner', suffixes: ['detergent_left', 'detergent_status'] }
    ];
    const consumables = [];
    for (const d of consDefs) {
      const cid = findSibling(null, ['sensor'], d.suffixes);
      const s = cid ? hass?.states[cid] : null;
      if (!s || ['unknown', 'unavailable'].includes(s.state)) continue;
      const val = Number(s.state);
      if (!Number.isNaN(val)) consumables.push({ ...d, entity_id: s.entity_id, val: Math.round(val) });
    }
    const lowCons = consumables.filter(c => c.val <= 10).sort((a, b) => a.val - b.val);

    let alertText = '';
    if (hasWaterWarn) alertText = this._t('Low water!');
    else if (errRaw && !okVals.has(String(errRaw).toLowerCase())) alertText = this._t(this._translateVacError(errRaw));
    else if (attrErr && !okVals.has(String(attrErr).toLowerCase())) alertText = this._t(this._translateVacError(attrErr));
    else if (st?.state === 'error' && lowCons.length) alertText = this._t('Check {label} ({percent}%)', { label: this._t(lowCons[0].label), percent: lowCons[0].val });
    else if (st?.state === 'error') alertText = this._t('Check error');
    else if (lowCons.length) alertText = this._t('{label} low ({percent}%)', { label: this._t(lowCons[0].label), percent: lowCons[0].val });

    const isError = st?.state === 'error' || hasWaterWarn || Boolean(errRaw && !okVals.has(String(errRaw).toLowerCase()));
    const room = hass?.states[roomId]?.state;
    const washing = st?.attributes?.washing === true;
    const bat = st?.attributes?.battery_level;

    let statusText = st?.state || '–';
    if (isError && alertText) statusText = `⚠️ ${alertText}`;
    else if (washing) statusText = this._t('Washing mop');
    else if (st?.state === 'cleaning') statusText = (room && !okVals.has(room.toLowerCase())) ? this._t('Cleaning: {room}', { room }) : this._t('Cleaning');
    else if (st?.state === 'returning') statusText = this._t('Returning');
    else if (st?.state === 'docked') statusText = lowCons.length
      ? this._t('⚠️ {label} {percent}%', { label: this._t(lowCons[0].label), percent: lowCons[0].val })
      : (bat !== undefined ? this._t('Dock · {battery}%', { battery: bat }) : this._t('Docked'));
    else if (st?.state === 'paused') statusText = this._t('Paused');

    return { isError, alertText, statusText, consumables, bat, room };
  },

  _toggleEntity(entityId) {
    if (!this._hass || !entityId) return;
    const domain = entityId.split('.')[0], st = this._hass.states[entityId];
    if (!st) return;
    if (domain === 'lock') this._call('lock', st.state === 'locked' ? 'unlock' : 'lock', { entity_id: entityId });
    else if (domain === 'cover') this._call('cover', st.state === 'open' ? 'close_cover' : 'open_cover', { entity_id: entityId });
    else if (domain === 'climate') this._call('climate', 'set_hvac_mode', { entity_id: entityId, hvac_mode: st.state === 'off' ? 'heat' : 'off' });
    else if (domain === 'vacuum') this._call('vacuum', st.state === 'cleaning' ? 'pause' : 'start', { entity_id: entityId });
    else if (domain === 'lawn_mower') this._call('lawn_mower', st.state === 'mowing' ? 'pause' : 'start_mowing', { entity_id: entityId });
    else if (['light', 'switch', 'media_player', 'input_boolean', 'automation', 'fan'].includes(domain)) this._call(domain, 'toggle', { entity_id: entityId });
    else this._fire('hass-more-info', { entityId });
  },

  _isControllableDomain(dom) {
    return ['light', 'switch', 'input_boolean', 'fan', 'automation', 'media_player', 'climate', 'cover', 'lock'].includes(dom);
  },

  _commonMediaApps() {
    return {
      'com.netflix.ninja': 'Netflix',
      'com.amazon.amazonvideo.livingroom': 'Prime Video',
      'com.google.android.youtube.tv': 'YouTube',
      'com.google.android.youtube.tvkids': 'YouTube Kids',
      'com.teamsmart.videomanager.tv': 'SmartTube',
      'com.disney.disneyplus': 'Disney+',
      'com.crunchyroll.crunchyroid': 'Crunchyroll',
      'com.spotify.tv.android': 'Spotify',
      'com.plexapp.android': 'Plex',
      'org.jellyfin.androidtv': 'Jellyfin',
      'de.telekom.magentatv.tv': 'MagentaTV',
      'com.apple.atve.androidtv.appletv': 'Apple TV',
      'tv.twitch.android.app': 'Twitch',
      'com.dazn': 'DAZN',
      'de.swr.avp.ard.tv': 'ARD Mediathek',
      'com.zdf.android.mediathek': 'ZDF Mediathek',
      'de.prosiebensat1digital.seventv': 'Joyn',
      'de.cbc.tvnow.firetv': 'RTL+',
      'de.exaring.waipu.firetv.live': 'waipu.tv',
      'tv.pluto.android': 'Pluto TV',
      'com.cbs.ott': 'Paramount+',
      'com.hbo.hbonow': 'Max',
      'org.xbmc.kodi': 'Kodi'
    };
  },

  _formatAppName(raw) {
    if (!raw) return '';
    const key = String(raw).trim();
    return this._commonMediaApps()[key] || key;
  },

  _resolveMediaState(entityId) {
    const st = entityId ? this._hass?.states?.[entityId] : null;
    if (!st) return null;
    const reg = this._hass?.entities || {};
    const devId = reg[entityId]?.device_id;
    const sibs = devId
      ? Object.keys(this._hass.states || {})
          .filter(eid => eid !== entityId && eid.startsWith('media_player.') && !reg[eid]?.disabled_by && reg[eid]?.device_id === devId)
          .map(eid => this._hass.states[eid])
          .filter(Boolean)
      : [];
    const all = [st, ...sibs];
    const playing = all.find(s => s.state === 'playing' || s.state === 'buffering');
    if (playing) return playing;
    const activeWithApp = all
      .filter(s => !['off', 'unavailable', 'unknown'].includes(s.state) && (s.attributes?.media_title || s.attributes?.app_name || s.attributes?.app_id))
      .sort((a, b) => Date.parse(b.last_changed || 0) - Date.parse(a.last_changed || 0));
    if (activeWithApp.length) return activeWithApp[0];
    return st;
  },

  _toggleTile(tile) {
    if (!this._hass) return;
    if (Array.isArray(tile.entities) && tile.entities.length) {
      const ctrl = tile.entities.filter(e => this._isControllableDomain(e.split('.')[0]));
      if (!ctrl.length) { this._openModal(tile, true); return; }
      const anyOn = ctrl.some(e => ['on', 'open', 'unlocked', 'playing', 'heat'].includes(this._hass.states[e]?.state));
      ctrl.forEach(e => {
        const d = e.split('.')[0];
        if (d === 'cover') this._call('cover', anyOn ? 'close_cover' : 'open_cover', { entity_id: e });
        else if (d === 'lock') this._call('lock', anyOn ? 'lock' : 'unlock', { entity_id: e });
        else if (d === 'climate') this._call('climate', 'set_hvac_mode', { entity_id: e, hvac_mode: anyOn ? 'off' : 'heat' });
        else this._call(d, anyOn ? 'turn_off' : 'turn_on', { entity_id: e });
      });
      return;
    }
    if (tile.entity) this._toggleEntity(tile.entity);
  },

  _runAction(actionCfg, defaultEntity) {
    if (!actionCfg || actionCfg.action === 'none') return;
    const { action } = actionCfg, entityId = actionCfg.entity || defaultEntity;
    if (action === 'navigate' && actionCfg.navigation_path) this._navigate(actionCfg.navigation_path);
    else if (action === 'more-info' && entityId) this._fire('hass-more-info', { entityId });
    else if (action === 'toggle' && entityId) this._toggleEntity(entityId);
    else if (action === 'call-service' && actionCfg.service) {
      const [d, s] = actionCfg.service.split('.');
      this._call(d, s, actionCfg.data || {}, actionCfg.target || {});
    }
  },

  _evalTile(tile) {
    const hass = this._hass;
    const st = tile.entity ? hass?.states?.[tile.entity] : null;
    const entityIcon = st?.attributes?.icon || hass?.entities?.[tile.entity]?.icon;
    let active = false, alert = false, sub = '', icon = tile.icon || entityIcon || 'mdi:circle', color = tile.color || '#ff9f0a', picture = null;
    if (!hass) return { active, alert, sub, icon, color, picture };

    if (tile.widget_type === 'energy_flow') {
      const pv = Math.round(Number(hass.states[tile.solar_entity]?.state || 0));
      const soc = hass.states[tile.soc_entity]?.state ?? '–';
      const batW = tile.battery_entity ? Math.round(Number(hass.states[tile.battery_entity]?.state || 0)) : null;
      const grid = tile.grid_entity ? Math.round(Number(hass.states[tile.grid_entity]?.state || 0)) : null;
      const home = tile.home_entity ? Math.round(Number(hass.states[tile.home_entity]?.state || 0)) : null;
      const parts = [`☀ ${pv} W`, `🔋 ${soc}%${batW !== null ? ` (${batW} W)` : ''}`];
      if (grid !== null) parts.push(`⚡ ${grid} W`);
      if (home !== null) parts.push(`🏠 ${home} W`);
      return { active: pv > 50, alert: false, sub: parts.join(' · '), icon: 'mdi:solar-power', color: '#30d158', picture: null };
    }
    if (tile.widget_type === 'trash') {
      return { active: false, alert: false, sub: 'Waste collection calendar', icon: 'mdi:trash-can-outline', color: '#30d158', picture: null };
    }
    if (tile.widget_type === 'appliance') {
      const st = hass.states[tile.entity]?.state || 'inactive';
      const done = tile.done_entity && hass.states[tile.done_entity]?.state === 'on';
      const running = !['off', 'inactive', 'power_off', 'unknown', 'unavailable'].includes(String(st).toLowerCase());
      return { active: done || running, alert: false, sub: done ? 'Done!' : (running ? st : 'Ready'), icon: tile.icon || entityIcon || 'mdi:washing-machine', color: done ? '#30d158' : '#0a84ff', picture: null };
    }

    if (tile.attribute && st) {
      const v = st.attributes?.[tile.attribute], u = tile.unit || '';
      return { active: ['on', 'open', 'unlocked', 'heating', 'playing', 'home'].includes(st.state), alert: false, sub: v !== undefined ? `${v}${u ? ' ' + u : ''}` : '–', icon, color, picture: st.attributes?.entity_picture || null };
    }
    if (tile.custom_sub) {
      return { active: st ? ['on', 'open', 'unlocked', 'playing', 'home'].includes(st.state) : false, alert: false, sub: this._evalTemplate(tile.custom_sub, tile), icon, color, picture: st?.attributes?.entity_picture || null };
    }
    if (Array.isArray(tile.entities) && tile.entities.length) {
      const doms = tile.entities.map(e => e.split('.')[0]);
      const onlyLights = doms.every(d => d === 'light');
      const ctrl = tile.entities.filter(e => this._isControllableDomain(e.split('.')[0]));
      const activeStates = new Set(['on', 'open', 'unlocked', 'playing', 'home', 'heating']);
      const onCount = tile.entities.filter(e => activeStates.has(hass.states[e]?.state)).length;
      const entries = tile.entities.map(e => {
        const s = hass.states[e];
        const nm = (s?.attributes?.friendly_name || e.split('.')[1]).trim();
        if (!s) return `${nm}: –`;
        const d = e.split('.')[0];
        if (d === 'light') {
          const b = s.state === 'on' && s.attributes?.brightness != null ? `${Math.round((s.attributes.brightness / 255) * 100)}%` : (s.state === 'on' ? this._t('On') : this._t('Off'));
          return `${nm}: ${b}`;
        }
        return `${nm}: ${this._formatState(s)}`;
      });
      const defaultIcon = onlyLights
        ? (onCount > 0 ? 'mdi:lightbulb-on' : 'mdi:lightbulb-outline')
        : (ctrl.length ? 'mdi:view-grid' : 'mdi:gauge');
      return {
        active: ctrl.length ? onCount > 0 : false,
        alert: false,
        sub: entries.join(' · '),
        marquee: true,
        icon: tile.icon || defaultIcon,
        color,
        picture
      };
    }
    if (!st) return { active, alert, sub: sub || '–', icon, color, picture };
    const domain = tile.entity.split('.')[0];

    if (domain === 'person') {
      active = st.state === 'home'; picture = st.attributes.entity_picture || null;
      sub = st.state === 'home' ? 'Home' : (st.state === 'not_home' ? 'Away' : st.state);
      if (tile.media_entity && hass.states[tile.media_entity]?.state === 'playing') {
        const m = hass.states[tile.media_entity];
        sub = m.attributes.media_title || 'Playing'; picture = m.attributes.entity_picture_local || m.attributes.entity_picture || picture; active = true;
      }
      color = '#30d158';
    } else if (domain === 'climate') {
      const cur = st.attributes.current_temperature, target = st.attributes.temperature;
      active = st.attributes.hvac_action === 'heating' && st.state !== 'off';
      sub = cur !== undefined ? `${Number(cur).toFixed(1)}°${target ? ` · ${this._t('Target')} ` + Number(target).toFixed(1) + '°' : ''}` : st.state;
    } else if (domain === 'lock') {
      active = st.state === 'unlocked'; sub = st.state === 'locked' ? 'Locked' : (active ? 'Unlocked' : st.state);
      icon = tile.icon || entityIcon || (active ? 'mdi:lock-open-variant' : 'mdi:lock'); color = active ? '#30d158' : '#ff453a';
    } else if (domain === 'cover') {
      const pos = st.attributes.current_position;
      active = st.state === 'open' || (pos != null && Number(pos) > 0);
      sub = pos != null ? `${Math.round(pos)}%` : (active ? 'Unlocked' : 'Closed');
      icon = tile.icon || entityIcon || (active ? 'mdi:garage-open-variant' : 'mdi:garage-variant'); color = '#0a84ff';
      return { active, alert, sub, icon, color, picture, fillPct: pos != null ? Number(pos) : null };
    } else if (domain === 'weather') {
      const tEnt = tile.temp_entity ? hass.states[tile.temp_entity] : null;
      const temp = tEnt ? Number(tEnt.state).toFixed(1) : st.attributes.temperature;
      sub = temp !== undefined ? `${temp} °C` : st.state; color = '#64d2ff';
    } else if (domain === 'light' || domain === 'switch') {
      active = st.state === 'on';
      const briPct = st.attributes.brightness != null ? Math.round((st.attributes.brightness / 255) * 100) : null;
      sub = active ? (tile.secondary_on || (briPct != null ? briPct + '%' : 'On')) : (tile.secondary_off || 'Off');
      let tinted = false;
      if (domain === 'light' && active) {
        if (Array.isArray(st.attributes.rgb_color) && st.attributes.rgb_color.length === 3) {
          color = `rgb(${st.attributes.rgb_color.join(',')})`; tinted = true;
        } else if (st.attributes.color_temp_kelvin && typeof this._kelvinToCss === 'function') {
          color = this._kelvinToCss(Number(st.attributes.color_temp_kelvin)); tinted = true;
        }
      }
      return { active, alert, sub, icon, color, picture, tinted, fillPct: domain === 'light' ? (active ? (briPct ?? 100) : 0) : null };
    } else if (domain === 'media_player') {
      const mst = this._resolveMediaState(tile.entity) || st;
      const showMedia = this._hasFreshMedia(mst, tile);
      active = showMedia || mst.state === 'on' || st.state === 'on';
      const rawApp = (tile.app_entity ? hass.states[tile.app_entity]?.state : null) || mst.attributes.app_name || mst.attributes.app_id || st.attributes.app_name || st.attributes.app_id || null;
      const app = rawApp ? this._formatAppName(rawApp) : null;
      const title = mst.attributes.media_title || st.attributes.media_title || '';
      const artist = mst.attributes.media_artist || st.attributes.media_artist || '';
      const stateLbl = { off: 'Off', idle: 'Inactive', standby: 'Standby', paused: 'Paused', on: 'On', playing: 'Playing' }[mst.state] || mst.state;
      const hasActiveMeta = showMedia && Boolean(title);
      sub = hasActiveMeta
        ? (artist ? `${title} · ${artist}` : title)
        : (active && app && !['unknown', 'unavailable'].includes(app) ? app : stateLbl);
      color = '#bf5af2';
      const mediaPic = showMedia ? (mst.attributes.entity_picture_local || mst.attributes.entity_picture || st.attributes.entity_picture_local || st.attributes.entity_picture || null) : null;
      const mt = showMedia ? this._getMediaTiming(mst) : { pct: null, playing: false };
      return { active, alert, sub, icon, color, picture: mediaPic, mediaPic, mediaProg: mt.pct, mediaTitle: hasActiveMeta ? title : '', mediaArtist: hasActiveMeta ? (artist || app || '') : '', mediaPlaying: mt.playing };
    } else if (domain === 'vacuum') {
      const v = this._getVacuumDetails(tile);
      active = ['cleaning', 'returning'].includes(st.state);
      alert = v.isError;
      sub = v.statusText;
      icon = v.isError ? 'mdi:robot-vacuum-alert' : (tile.icon || entityIcon || 'mdi:robot-vacuum');
      color = v.isError ? '#ff453a' : '#0a84ff';
    } else if (domain === 'lawn_mower') {
      const bat = tile.battery_entity ? hass.states[tile.battery_entity]?.state : null;
      active = st.state === 'mowing'; sub = bat ? `${st.state} · ${bat}%` : st.state; color = '#30d158';
    } else if (domain === 'binary_sensor') {
      active = st.state === 'on';
      sub = this._formatState(st);
    } else if (domain === 'sensor') {
      active = false;
      sub = this._formatState(st);
      const u = st.attributes?.unit_of_measurement || '';
      const num = Number(st.state);
      if (u === '%' && !Number.isNaN(num)) {
        const pct = Math.max(0, Math.min(100, Math.round(num)));
        const barCol = st.attributes?.device_class === 'battery'
          ? (pct <= 15 ? '#ff453a' : (pct <= 35 ? '#ff9f0a' : '#30d158'))
          : '#0a84ff';
        return { active, alert: st.attributes?.device_class === 'battery' && pct <= 15, sub, icon, color: barCol, picture, fillPct: pct };
      }
    } else if (domain === 'fan') {
      active = st.state === 'on';
      const hasSpeed = (Number(st.attributes.supported_features || 0) & 1) !== 0;
      const pct = hasSpeed && st.attributes.percentage != null ? `${Math.round(st.attributes.percentage)}%` : null;
      const preset = st.attributes.preset_mode || null;
      sub = active ? (tile.secondary_on || [pct, preset].filter(Boolean).join(' · ') || 'On') : (tile.secondary_off || 'Off');
    } else {
      active = !['off', 'closed', 'locked', 'idle', 'standby', 'unavailable', 'unknown', 'not_home'].includes(st.state);
      sub = this._formatState(st);
    }
    if (!picture) picture = st.attributes?.entity_picture_local || st.attributes?.entity_picture || null;
    return { active, alert, sub, icon, color, picture };
  },

  _getVacuumRooms(tile) {
    if (Array.isArray(tile.rooms) && tile.rooms.length) return tile.rooms;
    const st = tile.entity ? this._hass?.states[tile.entity] : null;
    const raw = st?.attributes?.rooms;
    if (raw && typeof raw === 'object') {
      const list = Array.isArray(raw) ? raw : Object.values(raw).flat();
      return list.map(r => ({ id: r.id ?? r.segment_id, name: r.name })).filter(r => r.id !== undefined && r.name);
    }
    return [];
  },

  _cleanVacuumRooms(vacuumEntity, segmentIds) {
    const ids = (Array.isArray(segmentIds) ? segmentIds : [segmentIds]).map(Number).filter(n => !Number.isNaN(n));
    if (!vacuumEntity || !ids.length) return;
    this._haptic('medium');
    this._call('dreame_vacuum', 'vacuum_clean_segment', { segments: ids.length === 1 ? ids[0] : ids }, { entity_id: vacuumEntity });
    this._toast('Room cleaning started');
  },

  async _cleanVacuumArea(vacuumEntity, areaId) {
    if (!vacuumEntity || !areaId || !this._hass) return;
    this._haptic('medium');
    try {
      await this._hass.callService('vacuum', 'clean_area', { cleaning_area_id: [areaId] }, { entity_id: vacuumEntity });
      this._toast('Room cleaning started');
    } catch (err) {
      this._toast(this._t('Room cleaning failed: {error}', { error: err.message || err }), true);
    }
  },

  _findVacuumForRoom(roomName) {
    if (!roomName || !this._hass) return null;
    const target = roomName.trim().toLowerCase();
    const area = Object.values(this._hass.areas || {}).find(a => (a.name || '').trim().toLowerCase() === target);
    const areaId = area?.area_id;
    const cleanAreaFeature = 1 << 14;
    const areaCleaningVacuums = new Set();

    const vacTiles = new Map();
    for (const t of this._allTiles()) {
      if (t.entity?.startsWith('vacuum.')) vacTiles.set(t.entity, t);
    }
    for (const eid of Object.keys(this._hass.states || {})) {
      if (eid.startsWith('vacuum.') && !vacTiles.has(eid)) vacTiles.set(eid, { entity: eid });
    }

    for (const t of vacTiles.values()) {
      const state = this._hass.states[t.entity];
      const registryEntry = this._hass.entities?.[t.entity];
      const features = Number(state?.attributes?.supported_features ?? registryEntry?.supported_features ?? 0);
      if ((features & cleanAreaFeature) !== 0) {
        areaCleaningVacuums.add(t.entity);
        if (!areaId) continue;
        this._fetchVacuumAreaMapping(t.entity);
        const mapping = this._vacAreaMapCache?.[t.entity]?.mapping ?? registryEntry?.options?.vacuum?.area_mapping;
        if (mapping) {
          if (!Object.prototype.hasOwnProperty.call(mapping, areaId)) continue;
          if (Array.isArray(mapping[areaId]) && !mapping[areaId].length) continue;
        }
        return { entity: t.entity, areaId, areaName: area.name };
      }
    }

    const aliases = {
      'küche': ['kitchen'],
      'wohnzimmer': ['living room', 'living'],
      'schlafzimmer': ['bedroom', 'master bedroom'],
      'badezimmer': ['bathroom', 'bath'],
      'flur': ['hallway', 'corridor', 'hall'],
      'abstellraum': ['closet', 'storage'],
      'ankleide': ['closet', 'dressing'],
      'arbeitszimmer': ['office', 'study'],
      'kinderzimmer': ['kids room', 'nursery'],
      'esszimmer': ['dining room', 'dining']
    };
    const needles = [target, ...(aliases[target] || [])];

    for (const t of vacTiles.values()) {
      if (areaCleaningVacuums.has(t.entity)) continue;
      const rooms = this._getVacuumRooms(t);
      const hit = rooms.find(r => {
        const name = String(r.name || '').toLowerCase();
        return name && needles.some(n => n.includes(name) || name.includes(n));
      });
      if (hit) return { entity: t.entity, room: hit };
    }
    return null;
  },
  _formatState(st) {
    if (!st) return '';
    if (typeof this._hass?.formatEntityState === 'function') {
      try { return this._hass.formatEntityState(st); } catch { }
    }
    const u = st.attributes?.unit_of_measurement;
    return u ? `${st.state} ${u}` : String(st.state ?? '');
  },

  _getVacuumMapCamera(tile) {
    if (tile?.camera_entity) return tile.camera_entity;
    const eid = tile?.entity;
    if (!eid || !this._hass) return '';

    const reg = this._hass.entities || {};
    const devId = reg[eid]?.device_id;
    if (devId) {
      const cams = Object.entries(reg)
        .filter(([k, r]) => r.device_id === devId && !r.disabled_by && !r.hidden_by && k.startsWith('camera.') && this._hass.states[k])
        .map(([k]) => k);
      const mapCam = cams.find(k => /current_map/i.test(k))
        || cams.find(k => /map|karte/i.test(k + ' ' + (this._hass.states[k]?.attributes?.friendly_name || '')))
        || cams[0];
      if (mapCam) return mapCam;
    }

    const prefix = eid.replace(/^vacuum\./, '');
    for (const cand of [`camera.${prefix}_current_map`, `camera.${prefix}_map`]) {
      if (this._hass.states[cand]) return cand;
    }
    return Object.keys(this._hass.states).find(k => k.startsWith('camera.') && k.includes(prefix) && /map/i.test(k)) || '';
  },

  _fetchVacuumAreaMapping(entityId) {
    if (!this._hass || !entityId) return;
    if (!this._vacAreaMapCache) this._vacAreaMapCache = {};
    if (this._vacAreaMapCache[entityId]) return;
    this._vacAreaMapCache[entityId] = { loading: true, mapping: null };
    this._hass.callWS({ type: 'config/entity_registry/get', entity_id: entityId })
      .then(entry => {
        this._vacAreaMapCache[entityId] = { loading: false, mapping: entry?.options?.vacuum?.area_mapping || null };
        this._render();
      })
      .catch(() => {
        this._vacAreaMapCache[entityId] = { loading: false, mapping: null };
      });
  },

  _isLightDimmable(entityId) {
    const st = entityId ? this._hass?.states?.[entityId] : null;
    if (!st) return false;
    const modes = st.attributes?.supported_color_modes || [];
    return st.attributes?.brightness != null || modes.some(m => m && m !== 'onoff' && m !== 'unknown');
  },

  _getGroupBrightnessInfo(entities = []) {
    const lights = (entities || []).filter(e => e.startsWith('light.') && this._hass?.states[e]);
    const snap = lights.map(eid => {
      const st = this._hass.states[eid];
      const on = st.state === 'on';
      const dimmable = this._isLightDimmable(eid);
      const bri = on ? Math.round(((st.attributes?.brightness ?? 255) / 255) * 100) : 0;
      return { eid, on, bri, dimmable };
    });
    const onLights = snap.filter(l => l.on);
    const avg = onLights.length ? Math.round(onLights.reduce((s, l) => s + l.bri, 0) / onLights.length) : 0;
    return { lights, onLights, avg, snap };
  },

  _calcProportionalBrightness(snap, startAvg, targetAvg) {
    const tAvg = Math.max(0, Math.min(100, Math.round(Number(targetAvg) || 0)));
    if (tAvg <= 0) return snap.filter(l => l.on).map(l => ({ ...l, pct: 0 }));
    if (startAvg <= 0) return snap.map(l => ({ ...l, pct: tAvg }));
    if (tAvg <= startAvg) {
      const factor = tAvg / startAvg;
      return snap.filter(l => l.on).map(l => ({
        ...l,
        pct: Math.max(1, Math.min(100, Math.round(l.bri * factor)))
      }));
    }
    const frac = (tAvg - startAvg) / Math.max(1, 100 - startAvg);
    return snap.filter(l => l.on).map(l => ({
      ...l,
      pct: Math.max(1, Math.min(100, Math.round(l.bri + (100 - l.bri) * frac)))
    }));
  },

  _applyProportionalBrightness(snap, startAvg, targetAvg) {
    const changes = this._calcProportionalBrightness(snap, startAvg, targetAvg);
    for (const c of changes) {
      if (c.pct <= 0) this._call('light', 'turn_off', { entity_id: c.eid });
      else if (c.dimmable) this._call('light', 'turn_on', { entity_id: c.eid, brightness_pct: c.pct });
      else this._call('light', 'turn_on', { entity_id: c.eid });
    }
  },

  _checkShowWhen(tile) {
    const sw = tile?.show_when;
    if (!sw || !this._hass) return true;
    const eid = sw.entity || tile.entity;
    const st = eid ? this._hass.states[eid] : null;
    if (!st) return false;
    const val = sw.attribute ? st.attributes?.[sw.attribute] : st.state;
    if (sw.state !== undefined && sw.state !== '') {
      const list = Array.isArray(sw.state) ? sw.state.map(String) : String(sw.state).split(',').map(s => s.trim());
      if (!list.includes(String(val))) return false;
    }
    if (sw.state_not !== undefined && sw.state_not !== '') {
      const list = Array.isArray(sw.state_not) ? sw.state_not.map(String) : String(sw.state_not).split(',').map(s => s.trim());
      if (list.includes(String(val))) return false;
    }
    if (sw.above !== undefined && sw.above !== '' && !(Number(val) > Number(sw.above))) return false;
    if (sw.below !== undefined && sw.below !== '' && !(Number(val) < Number(sw.below))) return false;
    return true;
  },

  _hasFreshMedia(st, tile = null) {
    if (!st) return false;
    if (st.state === 'playing' || st.state === 'buffering') return true;
    if (['idle', 'on'].includes(st.state) && (st.attributes?.media_title || (st.attributes?.app_name && !['', 'unknown', 'unavailable'].includes(String(st.attributes.app_name))))) return true;
    if (st.state !== 'paused') return false;
    const staleMin = Number(tile?.media_stale_minutes ?? this._config?.media_stale_minutes ?? 15);
    if (staleMin <= 0) return false;
    const ts = new Date(st.last_changed || 0).getTime();
    return ts > 0 && (Date.now() - ts) < staleMin * 60000;
  },

  _getMediaTiming(st) {
    const a = st?.attributes || {};
    const dur = Number(a.media_duration || 0);
    let pos = Number(a.media_position || 0);
    const playing = st?.state === 'playing' || st?.state === 'buffering';
    if (playing && a.media_position_updated_at) {
      const elapsed = (Date.now() - new Date(a.media_position_updated_at).getTime()) / 1000;
      if (elapsed > 0) pos += elapsed;
    }
    const ended = playing && dur > 0 && pos >= dur;
    if (dur > 0) pos = Math.max(0, Math.min(dur, pos));
    return { pos, dur, playing, ended, pct: dur > 0 ? (pos / dur) * 100 : null };
  },
});
Object.assign(AppleHomeGridCard.prototype, {
  async _mountHaMap(container, entityId, interactive = false, hoursToShow = null) {
    if (!container || !entityId || !this._hass) return;
    const hours = Number(hoursToShow ?? this._userPrefs?.mapHours?.[entityId] ?? 0);
    const mountKey = `${entityId}|${hours}|${interactive ? 1 : 0}`;
    if (container.dataset.mountedEntity === mountKey && container.firstElementChild) {
      container.firstElementChild.hass = this._hass;
      return;
    }
    container.dataset.mountedEntity = mountKey;
    container.innerHTML = '';
    try {
      const cfg = {
        type: 'map',
        entities: [entityId],
        default_zoom: interactive ? 15 : 14,
        hours_to_show: hours,
        auto_fit: true,
        dark_mode: this._prefs.theme !== 'light-glass'
      };
      let card;
      if (window.loadCardHelpers) {
        const helpers = await window.loadCardHelpers();
        card = helpers.createCardElement(cfg);
      } else {
        card = document.createElement('hui-map-card');
        if (typeof card.setConfig === 'function') card.setConfig(cfg);
      }
      card.style.cssText = `display:block;width:100%;height:100%;--ha-card-border-radius:12px;--ha-card-border-width:0;${interactive ? '' : 'pointer-events:none;'}`;
      card.hass = this._hass;
      if (container.isConnected) {
        container.appendChild(card);
        const fixMapFill = () => {
          const sr = card.shadowRoot;
          if (!sr) return;
          if (!sr.getElementById('ahgc-map-fill')) {
            const st = document.createElement('style');
            st.id = 'ahgc-map-fill';
            st.textContent = `ha-card, #root, ha-map { height: 100% !important; min-height: 100% !important; padding-bottom: 0 !important; border-radius: 12px !important; }`;
            sr.appendChild(st);
          }
        };
        setTimeout(fixMapFill, 60);
        setTimeout(fixMapFill, 260);
      }
    } catch {
      container.innerHTML = '<div class="sub-lbl" style="padding:8px;">HA card is unavailable</div>';
    }
  },

  _mountScheduler(container, entityId, compact = false) {
    if (!container || !entityId) return;
    if (container.dataset.mountedEntity === entityId && container.firstElementChild) {
      container.firstElementChild.hass = this._hass;
      return;
    }
    container.dataset.mountedEntity = entityId;
    container.innerHTML = '';

    const isLight = this._prefs.theme === 'light-glass';
    const accent = this._config.scheduler_accent || '#0a84ff';
    const userCss = this._config.scheduler_css || '';

    const glassPanel = isLight ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.06)';
    const glassBorder = isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.09)';

    const glassCss = `
      :host {
        --primary-background-color: ${glassPanel} !important;
        --secondary-background-color: ${glassPanel} !important;
        --card-background-color: transparent !important;
        --ha-card-background: transparent !important;
        --divider-color: ${glassBorder} !important;
        --primary-color: ${accent} !important;
      }
      ha-card {
        background: transparent !important;
        border: none !important;
        box-shadow: none !important;
        padding: 0 !important;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif !important;
      }
      svg, canvas {
        border-radius: 16px !important;
      }
      button {
        border-radius: 999px !important;
      }
      ${userCss}
    `;

    const inject = card => {
      const sr = card.shadowRoot;
      if (!sr) return;
      let st = sr.querySelector('#ahgc-sched-glass');
      if (!st) {
        st = document.createElement('style');
        st.id = 'ahgc-sched-glass';
        sr.appendChild(st);
      }
      if (st.textContent !== glassCss) st.textContent = glassCss;
    };

    const create = () => {
      const card = document.createElement('universal-scheduler-card');
      const glassPanel = isLight ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.06)';
      const glassBorder = isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.09)';

      card.style.cssText = [
        'display:block;width:100%;',
        '--ha-card-background:transparent;',
        '--card-background-color:transparent;',
        `--primary-background-color:${glassPanel};`,
        `--secondary-background-color:${glassPanel};`,
        `--divider-color:${glassBorder};`,
        '--ha-card-border-width:0;',
        '--ha-card-box-shadow:none;',
        '--ha-card-border-radius:18px;',
        `--primary-color:${accent};`,
        '--accent-color:#ff9f0a;',
        `--primary-text-color:${isLight ? '#1c1c1e' : '#f5f5f7'};`,
        `--secondary-text-color:${isLight ? 'rgba(60,60,67,0.65)' : 'rgba(235,235,245,0.62)'};`
      ].join('');
      if (typeof card.setConfig === 'function') {
        card.setConfig({
          entity: entityId,
          show_current_value: true,
          show_points_editor: !compact,
          show_graph_settings: !compact,
          allow_schedule_editing: !compact,
          allow_advanced_settings: false,
          allow_toggle: true,
          show_weekdays: !compact,
          custom_css: glassCss
        });
      }
      if (this._hass) card.hass = this._hass;
      container.appendChild(card);

      // Re-Inject falls universal-scheduler-card sein Shadow-DOM neu rendert
      const obs = new MutationObserver(() => inject(card));
      setTimeout(() => {
        inject(card);
        if (card.shadowRoot) obs.observe(card.shadowRoot, { childList: true });
      }, 80);
    };

    if (!this._isUniversalSchedulerInstalled()) {
      container.innerHTML = `
        <div class="center-col" style="padding:14px 8px;text-align:center;">
          <ha-icon icon="mdi:calendar-alert" style="--mdc-icon-size:28px;opacity:0.65;"></ha-icon>
          <div style="font-size:13px;font-weight:700;">Universal Scheduler missing</div>
          <a class="pill-action on" href="https://github.com/schblondie/universal_scheduler" target="_blank" rel="noopener noreferrer" style="text-decoration:none;font-size:12px;padding:6px 12px;">
            Open GitHub ↗
          </a>
        </div>`;
      return;
    }

    if (customElements.get('universal-scheduler-card')) create();
    else {
      container.innerHTML = '<div class="sub-lbl" style="padding:10px;">Loading Curve Scheduler…</div>';
      const urls = [
        '/universal_scheduler/universal-scheduler-card.js',
        '/hacsfiles/universal_scheduler/universal-scheduler-card.js',
        '/local/universal-scheduler-card.js'
      ];
      urls.forEach(src => {
        if (document.querySelector(`script[src="${src}"]`)) return;
        const s = document.createElement('script');
        s.type = 'module';
        s.src = src;
        document.head.appendChild(s);
      });
      let resolved = false;
      const timer = setTimeout(() => {
        if (!resolved && container.isConnected && !customElements.get('universal-scheduler-card')) {
          container.innerHTML = '<div class="sub-lbl" style="padding:10px;color:#ff453a;">universal-scheduler-card resource not loaded. Add card JS to Lovelace resources.</div>';
        }
      }, 4000);
      customElements.whenDefined('universal-scheduler-card').then(() => {
        resolved = true;
        clearTimeout(timer);
        if (container.isConnected) { container.innerHTML = ''; create(); }
      });
    }
  },

  async _renderHistoryGraph(container, seriesCfg, hours = 12) {
    if (!container || !this._hass || !seriesCfg.length) return;
    const key = seriesCfg.map(s => `${s.entity}:${s.attribute || ''}`).join(',') + `|${hours}`;
    if (container.dataset.histKey === key && (Date.now() - Number(container.dataset.histTs || 0)) < 60000) return;
    container.dataset.histKey = key;
    container.dataset.histTs = String(Date.now());

    const palette = ['#0a84ff', '#ffd60a', '#30d158', '#ff453a', '#bf5af2', '#64d2ff'];
    const now = Date.now(), startMs = now - hours * 3600 * 1000;
    const ids = [...new Set(seriesCfg.map(s => s.entity))].join(',');
    const needAttrs = seriesCfg.some(s => s.attribute);
    const url = `history/period/${new Date(startMs).toISOString()}?filter_entity_id=${encodeURIComponent(ids)}&minimal_response${needAttrs ? '' : '&no_attributes'}`;

    let raw = [];
    try { raw = await this._hass.callApi('GET', url); } catch { raw = []; }
    if (!container.isConnected) return;

    const byEnt = {};
    (Array.isArray(raw) ? raw : []).forEach(arr => { if (arr?.[0]?.entity_id) byEnt[arr[0].entity_id] = arr; });
    const tempUnit = this._hass.config?.unit_system?.temperature || '°C';

    const parsed = seriesCfg.map((cfg, idx) => {
      const pts = [];
      for (const p of (byEnt[cfg.entity] || [])) {
        const v = Number(cfg.attribute ? p.attributes?.[cfg.attribute] : p.state);
        const t = new Date(p.last_changed || p.last_updated).getTime();
        if (!Number.isNaN(v) && !Number.isNaN(t)) pts.push({ t, v });
      }
      const curState = this._hass.states[cfg.entity];
      const curVal = Number(cfg.attribute ? curState?.attributes?.[cfg.attribute] : curState?.state);
      if (!Number.isNaN(curVal)) pts.push({ t: now, v: curVal });

      let unit = cfg.unit || curState?.attributes?.unit_of_measurement || '';
      if (!unit && (cfg.entity.startsWith('climate.') || /temp/i.test(cfg.attribute || ''))) unit = tempUnit;
      if (!unit && /hum|batt|soc|progres/i.test((cfg.attribute || '') + cfg.entity)) unit = '%';

      return {
        name: cfg.name || curState?.attributes?.friendly_name || cfg.entity.split('.')[1],
        unit,
        color: cfg.color || palette[idx % palette.length],
        pts,
        cur: Number.isNaN(curVal) ? null : curVal
      };
    });

    const allVals = parsed.flatMap(s => s.pts.map(p => p.v));
    if (!allVals.length) { container.innerHTML = '<div class="sub-lbl">No history data</div>'; return; }
    const realMin = Math.min(...allVals), realMax = Math.max(...allVals);
    let minV = realMin, maxV = realMax;
    if (minV === maxV) { minV -= 1; maxV += 1; }
    const pad = (maxV - minV) * 0.08;
    minV -= pad; maxV += pad;

    const W = 320, H = 115;
    const xOf = t => ((t - startMs) / (now - startMs)) * W;
    const yOf = v => H - ((v - minV) / (maxV - minV)) * (H - 12) - 6;
    const fmt = (v, u) => `${Number(v).toFixed(Math.abs(v) < 10 && v % 1 ? 2 : (v % 1 ? 1 : 0))}${u ? ' ' + u : ''}`;
    const mainUnit = parsed[0]?.unit || '';

    const paths = parsed.map((s, i) => {
      if (s.pts.length < 2) return '';
      const d = s.pts.map((p, pi) => `${pi === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' ');
      const area = parsed.length === 1 ? `<path d="${d} L${W},${H} L0,${H} Z" fill="url(#ahgc-g-${i})" opacity="0.32"/>` : '';
      return `<defs><linearGradient id="ahgc-g-${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${s.color}"/><stop offset="100%" stop-color="${s.color}" stop-opacity="0"/></linearGradient></defs>${area}<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }).join('');

    const grid = [0.2, 0.5, 0.8].map(f => `<line x1="0" y1="${(H * f).toFixed(1)}" x2="${W}" y2="${(H * f).toFixed(1)}" stroke="currentColor" stroke-opacity="0.1" stroke-dasharray="3 4"/>`).join('');
    const legend = parsed.map(s => `<span><i class="hist-dot" style="background:${s.color}"></i>${this._esc(s.name)}${s.cur !== null ? ` <b>${fmt(s.cur, s.unit)}</b>` : ''}</span>`).join('');

    container.innerHTML = `
      <div class="hist-legend">${legend}</div>
      <div class="hist-stage">
        <div class="hist-tip"></div>
        <svg class="hist-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          ${grid}${paths}
          <line class="hist-cur" x1="0" y1="0" x2="0" y2="${H}" stroke="#fff" stroke-opacity="0.5" stroke-width="1" stroke-dasharray="2 2" style="display:none;"/>
        </svg>
      </div>
      <div class="hist-meta"><span>-${hours}h</span><span>Min ${fmt(realMin, mainUnit)} / Max ${fmt(realMax, mainUnit)}</span><span>Now</span></div>`;

    const stage = container.querySelector('.hist-stage');
    const tip = container.querySelector('.hist-tip');
    const curLine = container.querySelector('.hist-cur');

    const showAt = clientX => {
      const r = stage.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      const targetT = startMs + frac * (now - startMs);
      const sx = (frac * W).toFixed(1);
      curLine.setAttribute('x1', sx);
      curLine.setAttribute('x2', sx);
      curLine.style.display = 'block';

      const rows = parsed.map(s => {
        if (!s.pts.length) return '';
        let best = s.pts[0];
        for (const p of s.pts) {
          if (p.t <= targetT) best = p;
          else break;
        }
        return `<div><i class="hist-dot" style="background:${s.color}"></i>${this._esc(s.name)}: <b>${fmt(best.v, s.unit)}</b></div>`;
      }).join('');

      const tStr = new Date(targetT).toLocaleTimeString(this._i18nLocale, { hour: '2-digit', minute: '2-digit' });
      tip.innerHTML = `<div style="opacity:0.7;margin-bottom:2px;">${tStr}</div>${rows}`;
      tip.classList.add('show');
      tip.style.left = frac > 0.62 ? 'auto' : `${Math.min(r.width - 140, Math.max(6, frac * r.width + 8))}px`;
      tip.style.right = frac > 0.62 ? `${Math.max(6, (1 - frac) * r.width + 8)}px` : 'auto';
    };

    const hideTip = () => { tip.classList.remove('show'); curLine.style.display = 'none'; };
    stage.addEventListener('pointerdown', e => { e.stopPropagation(); showAt(e.clientX); });
    stage.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || e.buttons) showAt(e.clientX); });
    stage.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') hideTip(); });
    stage.addEventListener('pointerleave', hideTip);
  },

  _fmtWatt(w, signed = false) {
    const n = Number(w) || 0;
    const abs = Math.abs(n);
    const sign = signed && n >= 5 ? '+' : (n < 0 ? '−' : '');
    return abs >= 1000 ? `${sign}${(abs / 1000).toFixed(2)} kW` : `${sign}${Math.round(abs)} W`;
  },

  _renderEnergyFlowSvg(tile) {
    const val = id => id ? Math.round(Number(this._hass?.states[id]?.state || 0)) : 0;
    const pv = val(tile.solar_entity);
    const batRaw = val(tile.battery_entity);
    const bat = tile.invert_battery ? -batRaw : batRaw;
    const gridRaw = val(tile.grid_entity);
    const grid = tile.invert_grid ? -gridRaw : gridRaw;
    const home = val(tile.home_entity);
    const soc = tile.soc_entity ? (this._hass?.states[tile.soc_entity]?.state ?? '–') : '–';

    const pvCls = pv >= 10 ? 'flow-line' : 'flow-line idle';
    const batCls = Math.abs(bat) >= 5 ? (bat > 0 ? 'flow-line' : 'flow-line rev') : 'flow-line idle';
    const gridCls = Math.abs(grid) >= 10 ? (grid > 0 ? 'flow-line rev' : 'flow-line') : 'flow-line idle';
    const homeCls = home >= 10 ? 'flow-line' : 'flow-line idle';
    const gridCol = grid >= 10 ? '#ff453a' : '#0a84ff';

    return `
      <svg class="energy-svg" viewBox="0 0 280 120" preserveAspectRatio="xMidYMid meet">
        <path data-ef-p="pv" d="M 84 28 Q 114 28 134 54" class="${pvCls}" stroke="#ffd60a" />
        <path data-ef-p="grid" d="M 146 54 Q 166 28 196 28" class="${gridCls}" stroke="${gridCol}" />
        <path data-ef-p="bat" d="M 134 66 Q 114 92 84 92" class="${batCls}" stroke="#30d158" />
        <path data-ef-p="home" d="M 146 66 Q 166 92 196 92" class="${homeCls}" stroke="#64d2ff" />
        <circle cx="140" cy="60" r="7" fill="rgba(128,128,128,0.22)" stroke="rgba(255,255,255,0.28)" stroke-width="1.5" />
        <rect x="2" y="7" width="82" height="42" rx="13" fill="rgba(128,128,128,0.16)" stroke="rgba(255,214,10,0.42)" stroke-width="1" />
        <text x="43" y="22" text-anchor="middle" font-size="9.5" font-weight="600" fill="currentColor" opacity="0.72">Solar</text>
        <text data-ef-t="pv" x="43" y="39" text-anchor="middle" font-size="12" font-weight="700" fill="#ffd60a">${this._fmtWatt(pv)}</text>
        <rect data-ef-r="grid" x="196" y="7" width="82" height="42" rx="13" fill="rgba(128,128,128,0.16)" stroke="${gridCol}" stroke-opacity="0.45" stroke-width="1" />
        <text data-ef-t="grid-lbl" x="237" y="22" text-anchor="middle" font-size="9.5" font-weight="600" fill="currentColor" opacity="0.72">${grid <= -10 ? 'Export' : 'Grid'}</text>
        <text data-ef-t="grid" x="237" y="39" text-anchor="middle" font-size="12" font-weight="700" fill="${gridCol}">${this._fmtWatt(Math.abs(grid))}</text>
        <rect x="2" y="71" width="82" height="42" rx="13" fill="rgba(128,128,128,0.16)" stroke="rgba(48,209,88,0.42)" stroke-width="1" />
        <text data-ef-t="soc" x="43" y="86" text-anchor="middle" font-size="9.5" font-weight="600" fill="currentColor" opacity="0.72">Battery · ${soc}%</text>
        <text data-ef-t="bat" x="43" y="103" text-anchor="middle" font-size="12" font-weight="700" fill="#30d158">${this._fmtWatt(bat, true)}</text>
        <rect x="196" y="71" width="82" height="42" rx="13" fill="rgba(128,128,128,0.16)" stroke="rgba(100,210,255,0.42)" stroke-width="1" />
        <text x="237" y="86" text-anchor="middle" font-size="9.5" font-weight="600" fill="currentColor" opacity="0.72">Home</text>
        <text data-ef-t="home" x="237" y="103" text-anchor="middle" font-size="12" font-weight="700" fill="#64d2ff">${this._fmtWatt(home)}</text>
      </svg>`;
  },

  _patchEnergyFlowSvg(box, tile) {
    if (!box.querySelector('.energy-svg')) { box.innerHTML = this._renderEnergyFlowSvg(tile); return; }
    const val = id => id ? Math.round(Number(this._hass?.states[id]?.state || 0)) : 0;
    const pv = val(tile.solar_entity);
    const bat = tile.invert_battery ? -val(tile.battery_entity) : val(tile.battery_entity);
    const grid = tile.invert_grid ? -val(tile.grid_entity) : val(tile.grid_entity);
    const home = val(tile.home_entity);
    const soc = tile.soc_entity ? (this._hass?.states[tile.soc_entity]?.state ?? '–') : '–';
    const gridCol = grid >= 10 ? '#ff453a' : '#0a84ff';
    const setP = (k, cls, col) => {
      const el = box.querySelector(`[data-ef-p="${k}"]`);
      if (!el) return;
      if (el.getAttribute('class') !== cls) el.setAttribute('class', cls);
      if (col && el.getAttribute('stroke') !== col) el.setAttribute('stroke', col);
    };
    const setT = (k, txt, col) => {
      const el = box.querySelector(`[data-ef-t="${k}"]`);
      if (!el) return;
      if (el.textContent !== txt) el.textContent = txt;
      if (col && el.getAttribute('fill') !== col) el.setAttribute('fill', col);
    };
    setP('pv', pv >= 10 ? 'flow-line' : 'flow-line idle');
    setP('bat', Math.abs(bat) >= 5 ? (bat > 0 ? 'flow-line' : 'flow-line rev') : 'flow-line idle');
    setP('grid', Math.abs(grid) >= 10 ? (grid > 0 ? 'flow-line rev' : 'flow-line') : 'flow-line idle', gridCol);
    setP('home', home >= 10 ? 'flow-line' : 'flow-line idle');
    setT('pv', this._fmtWatt(pv));
    setT('grid-lbl', grid <= -10 ? 'Export' : 'Grid');
    setT('grid', this._fmtWatt(Math.abs(grid)), gridCol);
    setT('soc', `Battery · ${soc}%`);
    setT('bat', this._fmtWatt(bat, true));
    setT('home', this._fmtWatt(home));
    const gRect = box.querySelector('[data-ef-r="grid"]');
    if (gRect && gRect.getAttribute('stroke') !== gridCol) gRect.setAttribute('stroke', gridCol);
  },

  async _fetchTrashCalendars(calendars = []) {
    if (!this._hass || !calendars.length) return [];
    const key = calendars.join(','), cached = this._calCache[key];
    if (cached && Date.now() - cached.ts < 300000) return cached.items;
    const now = new Date(), end = new Date(now.getTime() + 14 * 86400000), out = [];
    for (const cal of calendars) {
      try {
        const evs = await this._hass.callApi('GET', `calendars/${cal}?start=${now.toISOString()}&end=${end.toISOString()}`);
        if (Array.isArray(evs)) {
          evs.forEach(e => {
            const ds = e.start?.date || e.start?.dateTime;
            if (!ds) return;
            const d = new Date(ds);
            const days = Math.ceil((new Date(d.toDateString()) - new Date(now.toDateString())) / 86400000);
            if (days >= 0) out.push({ summary: e.summary || cal, days, date: d });
          });
        }
      } catch { }
    }
    out.sort((a, b) => a.days - b.days);
    this._calCache[key] = { ts: Date.now(), items: out.slice(0, 5) };
    return this._calCache[key].items;
  },

  _renderTileExtra(tile, sz) {
    const mode = tile.content_mode || 'auto';
    if (mode === 'compact') return '';
    const domain = tile.entity ? tile.entity.split('.')[0] : null;
    const isWide = sz.c >= 2 && sz.r === 1, isLarge = sz.c >= 2 && sz.r >= 2;
    if (!isWide && !isLarge) return '';

    if (tile.widget_type === 'energy_flow' && isLarge) return `<div class="energy-svg-wrap" data-energy-widget="${tile.id}"></div>`;
    if (tile.widget_type === 'history_graph' && isLarge) return `<div class="hist-wrap" data-hist-widget="${tile.id}"><span class="sub-lbl">Loading history…</span></div>`;
    if (tile.widget_type === 'trash' && isLarge) return `<div class="trash-list" data-trash-widget="${tile.id}"><span class="sub-lbl">Loading dates…</span></div>`;
    if (tile.widget_type === 'todo' && isLarge) return `<div class="todo-wrap" data-todo-widget="${tile.id}"><span class="sub-lbl">Loading list…</span></div>`;
    if (tile.widget_type === 'appliance') return `<div class="app-bar-wrap" data-app-widget="${tile.id}"></div>`;
    if (mode === 'custom') return `<div class="rich-custom" data-custom-body="${tile.id}"></div>`;
    if (mode === 'attributes' && Array.isArray(tile.display_attributes)) return `<div class="rich-attrs" data-attr-list="${tile.id}"></div>`;
    if (mode === 'scheduler' || (tile.scheduler && isLarge && mode === 'auto' && !['person', 'vacuum'].includes(domain))) {
      const se = tile.scheduler_entity || tile.entity;
      if (se && isLarge) return `<div class="rich-box sched-inline" data-inline-sched="${this._esc(se)}"></div>`;
    }
    if (isWide || mode === 'controls') {
      if (Array.isArray(tile.entities) && tile.entities.some(e => e.startsWith('light.') && this._isLightDimmable(e))) {
        return `<div class="inline-ctrl"><input type="range" min="0" max="100" value="0" class="mini-slider" data-inline-group-bri="${tile.id}"></div>`;
      }
      if (domain === 'light' && this._isLightDimmable(tile.entity)) return `<div class="inline-ctrl"><input type="range" min="0" max="100" value="0" class="mini-slider" data-inline-bri="${tile.entity}"></div>`;
      if (domain === 'climate') return `<div class="inline-ctrl"><button class="q-btn" data-q-temp="-0.5" data-eid="${tile.entity}">−</button><button class="q-btn" data-q-temp="0.5" data-eid="${tile.entity}">+</button></div>`;
      if (domain === 'media_player') return `<div class="inline-ctrl"><button class="mp-ico-btn" data-q-mp="media_play_pause" data-eid="${tile.entity}" title="Play/Pause"><ha-icon icon="mdi:play" style="--mdc-icon-size:20px;"></ha-icon></button><button class="mp-ico-btn" data-q-mp="media_next_track" data-eid="${tile.entity}" title="Next"><ha-icon icon="mdi:skip-next" style="--mdc-icon-size:19px;"></ha-icon></button></div>`;
      if (domain === 'vacuum') return `<div class="inline-ctrl"><button class="q-btn" data-q-vac="start" data-eid="${tile.entity}">▶</button><button class="q-btn" data-q-vac="return_to_base" data-eid="${tile.entity}">⌂</button></div>`;
      if (domain === 'lawn_mower') return `<div class="inline-ctrl"><button class="q-btn" data-q-mower="start_mowing" data-eid="${tile.entity}">▶</button><button class="q-btn" data-q-mower="dock" data-eid="${tile.entity}">⌂</button></div>`;
      if (domain === 'cover') return `<div class="inline-ctrl"><button class="q-btn" data-q-cov="open_cover" data-eid="${tile.entity}">▲</button><button class="q-btn" data-q-cov="close_cover" data-eid="${tile.entity}">▼</button></div>`;
      if (!isLarge) return '';
    }
    if (isLarge) {
      if (mode === 'map' || domain === 'person') {
        if (tile.camera_entity) return `<div class="rich-box" data-vac-map="${tile.camera_entity}"></div>`;
        if (domain === 'person') return `<div class="rich-box ha-map-host" data-person-map="${tile.entity}"></div>`;
      }
      if (domain === 'vacuum') {
        const vRooms = this._getVacuumRooms(tile);
        return `<div class="rich-box" data-vac-map="${this._esc(this._getVacuumMapCamera(tile))}"></div>
          <div class="rich-bar">
            <button class="q-btn" data-q-vac="start" data-eid="${tile.entity}">Start</button>
            <button class="q-btn" data-q-vac="pause" data-eid="${tile.entity}">Pause</button>
            <button class="q-btn" data-q-vac="return_to_base" data-eid="${tile.entity}">Docked</button>
            ${vRooms.slice(0, 3).map(r => `<button class="q-btn" data-room-vac="${this._esc(tile.entity)}|${r.id}" title="${this._esc(this._t('Vacuum {room}', { room: r.name }))}">${this._esc(r.name)}</button>`).join('')}
          </div>`;
      }
      if (domain === 'climate') return `<div class="rich-bar" style="margin-top:auto;"><button class="q-btn big" data-q-temp="-0.5" data-eid="${tile.entity}">−</button><button class="q-btn big" data-q-temp="0.5" data-eid="${tile.entity}">+</button></div>`;
      if (domain === 'media_player') return `
        <div class="mp-tile-prog" data-role="mp-tile-prog"><div></div></div>
        <div class="mp-tile-bar">
          <div class="mp-tile-trans">
            <button class="mp-ico-btn" data-q-mp="media_previous_track" data-eid="${tile.entity}" title="Back"><ha-icon icon="mdi:skip-previous" style="--mdc-icon-size:22px;"></ha-icon></button>
            <button class="mp-ico-btn play" data-q-mp="media_play_pause" data-eid="${tile.entity}" title="Play/Pause"><ha-icon icon="mdi:play" style="--mdc-icon-size:26px;"></ha-icon></button>
            <button class="mp-ico-btn" data-q-mp="media_next_track" data-eid="${tile.entity}" title="Next"><ha-icon icon="mdi:skip-next" style="--mdc-icon-size:22px;"></ha-icon></button>
          </div>
          <div class="mp-tile-vol">
            <ha-icon icon="mdi:volume-medium" style="--mdc-icon-size:15px;opacity:0.75;"></ha-icon>
            <input type="range" min="0" max="100" value="0" class="glass-slider" data-inline-vol="${tile.entity}">
          </div>
        </div>`;
      if (Array.isArray(tile.entities)) {
        const hasLights = tile.entities.some(e => e.startsWith('light.'));
        return `${hasLights ? `<input type="range" min="0" max="100" value="0" class="apple-slider" data-inline-group-bri="${tile.id}">` : ''}<div class="rich-chips">${tile.entities.slice(0, 6).map(eid => {
          const isCtrl = this._isControllableDomain(eid.split('.')[0]);
          const st = this._hass?.states[eid];
          const lbl = st?.attributes?.friendly_name || eid.split('.')[1].replace(/_/g, ' ');
          return isCtrl
            ? `<button class="mini-chip" data-q-toggle="${eid}">${this._esc(lbl)}</button>`
            : `<span class="mini-chip" data-q-sensor="${eid}">${this._esc(lbl)}: <b>${this._esc(this._formatState(st))}</b></span>`;
        }).join('')}</div>`;
      }
      if (domain === 'weather') return `<div class="rich-weather" data-weather-extra="${tile.entity}"></div>`;
    }
    return '';
  },

  _isUniversalSchedulerInstalled() {
    return Boolean(
      this._hass?.services?.universal_scheduler ||
      customElements.get('universal-scheduler-card')
    );
  },

  _mountSchedulerTab(container, entityId) {
    if (!container || !entityId || !this._hass) return;

    if (entityId.startsWith('vacuum.')) {
      this._mountVacuumScheduler(container, entityId);
      return;
    }

    if (!this._isUniversalSchedulerInstalled()) {
      container.innerHTML = `
        <div class="center-col" style="padding:20px 10px;text-align:center;">
          <ha-icon icon="mdi:calendar-alert" style="--mdc-icon-size:38px;opacity:0.65;"></ha-icon>
          <div style="font-size:15px;font-weight:700;">Universal Scheduler is not installed</div>
          <div class="sub-lbl" style="max-width:300px;line-height:1.4;">
            The <b>Universal Scheduler</b> HACS integration is required for schedules (simple and advanced).
          </div>
          <a class="pill-action on" href="https://github.com/schblondie/universal_scheduler" target="_blank" rel="noopener noreferrer" style="text-decoration:none;margin-top:6px;">
            Open GitHub repository ↗
          </a>
        </div>`;
      return;
    }

    const dom = entityId.split('.')[0];
    const defaultMode = ['switch', 'input_boolean', 'media_player'].includes(dom) ? 'simple' : 'advanced';
    let mode = this._userPrefs?.schedMode?.[entityId] || defaultMode;

    const renderMode = () => {
      container.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:12px;width:100%;">
          <div class="seg-ctrl">
            <button type="button" class="seg-btn ${mode === 'simple' ? 'active' : ''}" data-smode="simple">Simple (On/Off)</button>
            <button type="button" class="seg-btn ${mode === 'advanced' ? 'active' : ''}" data-smode="advanced">Advanced (Graph)</button>
          </div>
          <div data-sched-host="1" style="width:100%;"></div>
        </div>`;

      container.querySelectorAll('[data-smode]').forEach(btn => btn.addEventListener('click', () => {
        mode = btn.dataset.smode;
        if (!this._userPrefs.schedMode) this._userPrefs.schedMode = {};
        this._userPrefs.schedMode[entityId] = mode;
        this._saveUserSettings();
        renderMode();
      }));

      const host = container.querySelector('[data-sched-host]');
      if (mode === 'simple') this._mountSimpleScheduler(host, entityId);
      else this._mountScheduler(host, entityId, false);
    };

    renderMode();
  },

  async _mountSimpleScheduler(container, entityId) {
    if (!container || !entityId || !this._hass) return;
    container.innerHTML = '<div class="sub-lbl" style="padding:12px;text-align:center;">Loading schedule…</div>';

    const dom = entityId.split('.')[0];
    const st = this._hass.states[entityId];
    const friendly = st?.attributes?.friendly_name || entityId.split('.')[1];
    const toMin = hhmm => { const [h, m] = String(hhmm || '00:00').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
    const toHHMM = mins => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

    let existingCfg = null;
    try {
      const res = await this._hass.callWS({ type: 'universal_scheduler/get_schedulers' });
      existingCfg = res?.schedulers?.[entityId] || null;
    } catch { existingCfg = null; }
    if (!container.isConnected) return;

    const defaultMaxY = ['light', 'fan', 'cover', 'media_player'].includes(dom) ? 100 : (dom === 'climate' ? 22 : 1);
    const defaultMinY = dom === 'climate' ? 16 : 0;

    let enabled = existingCfg ? existingCfg.enabled !== false : true;
    let blocks = [];

    const parseGraphsToBlocks = cfg => {
      const out = [];
      const graphs = Array.isArray(cfg?.graphs) && cfg.graphs.length
        ? cfg.graphs
        : (Array.isArray(cfg?.points) ? [{ weekdays: cfg.weekdays || [0, 1, 2, 3, 4, 5, 6], min_y: cfg.min_y, max_y: cfg.max_y, points: cfg.points }] : []);
      for (const g of graphs) {
        const minY = Number(g.min_y ?? defaultMinY);
        const maxY = Number(g.max_y ?? defaultMaxY);
        const midY = (minY + maxY) / 2;
        const days = Array.isArray(g.weekdays) && g.weekdays.length ? [...g.weekdays] : [0, 1, 2, 3, 4, 5, 6];
        let openStart = null;
        for (const p of (g.points || [])) {
          const x = Number(p.x ?? 0), y = Number(p.y ?? minY);
          if (y > midY && openStart === null) openStart = x;
          else if (y <= midY && openStart !== null) {
            out.push({ start: toHHMM(openStart), end: toHHMM(x), days: [...days] });
            openStart = null;
          }
        }
        if (openStart !== null) out.push({ start: toHHMM(openStart), end: '23:59', days: [...days] });
      }
      return out;
    };

    if (existingCfg) blocks = parseGraphsToBlocks(existingCfg);

    const renderEmpty = () => {
      container.innerHTML = `
        <div class="center-col" style="padding:24px 10px;text-align:center;">
          <div class="sub-lbl">${this._t('No schedule for {value}', { value: this._esc(friendly) })}</div>
          <button class="pill-action on" data-bs-create="1" style="margin-top:8px;">+ Create schedule</button>
        </div>`;
      container.querySelector('[data-bs-create]')?.addEventListener('click', () => {
        blocks = [{ start: '07:00', end: '22:00', days: [0, 1, 2, 3, 4, 5, 6] }];
        enabled = true;
        renderEditor();
      });
    };

    const renderEditor = () => {
      container.innerHTML = `
        <div class="bsched-wrap">
          <div class="bsched-hdr">
            <label class="ios-row" style="flex:1;margin:0;">
              <span>Schedule active</span>
              <input type="checkbox" class="ios-chk" data-bs-en="1" ${enabled ? 'checked' : ''}>
            </label>
            ${existingCfg ? `<button class="q-btn" data-bs-del="1" style="color:#ff453a;" title="Delete schedule">🗑</button>` : ''}
          </div>
          <div class="bsched-list">
            ${blocks.length ? blocks.map((b, i) => `
              <div class="bsched-row" data-bi="${i}">
                <input type="time" class="bsched-time" data-bf="start" value="${b.start}">
                <span>→</span>
                <input type="time" class="bsched-time" data-bf="end" value="${b.end}">
                <div class="bsched-days">
                  ${dayLabels.map((dl, di) => `<button type="button" class="bsched-day ${b.days.includes(di) ? 'on' : ''}" data-bd="${di}">${dl}</button>`).join('')}
                </div>
                <button class="q-btn" data-bdel="${i}" style="color:#ff453a;">✕</button>
              </div>`).join('') : '<div class="sub-lbl" style="padding:6px;text-align:center;">No time periods (always off)</div>'}
          </div>
          <div class="btn-row">
            <button class="pill-action" data-badd="1">+ Time period</button>
            <button class="pill-action on" data-bsave="1">Save</button>
          </div>
        </div>`;

      container.querySelector('[data-bs-en]')?.addEventListener('change', e => {
        enabled = e.target.checked;
        const sw = this._findSchedulerSwitch(entityId);
        if (sw) this._call('switch', enabled ? 'turn_on' : 'turn_off', { entity_id: sw.entity_id });
      });

      container.querySelector('[data-bs-del]')?.addEventListener('click', async () => {
        if (!confirm(this._t('Are you sure you want to delete the schedule for "{name}"?', { name: friendly }))) return;
        try {
          await this._hass.callService('universal_scheduler', 'delete_scheduler', { entity_id: entityId });
          existingCfg = null;
          blocks = [];
          this._toast('Schedule deleted');
          renderEmpty();
        } catch (err) {
          this._toast(this._t('Error: {error}', { error: err?.message || err }), true);
        }
      });

      container.querySelectorAll('.bsched-row').forEach(row => {
        const i = Number(row.dataset.bi);
        row.querySelector('[data-bf="start"]')?.addEventListener('change', e => { blocks[i].start = e.target.value; });
        row.querySelector('[data-bf="end"]')?.addEventListener('change', e => { blocks[i].end = e.target.value; });
        row.querySelectorAll('[data-bd]').forEach(db => db.addEventListener('click', () => {
          const d = Number(db.dataset.bd);
          blocks[i].days = blocks[i].days.includes(d) ? blocks[i].days.filter(x => x !== d) : [...blocks[i].days, d].sort();
          db.classList.toggle('on', blocks[i].days.includes(d));
        }));
      });

      container.querySelectorAll('[data-bdel]').forEach(b => b.addEventListener('click', () => {
        blocks.splice(Number(b.dataset.bdel), 1);
        renderEditor();
      }));

      container.querySelector('[data-badd]')?.addEventListener('click', () => {
        blocks.push({ start: '18:00', end: '21:00', days: [0, 1, 2, 3, 4, 5, 6] });
        renderEditor();
      });

      container.querySelector('[data-bsave]')?.addEventListener('click', async () => {
        const byDays = new Map();
        for (const b of blocks) {
          const key = (b.days?.length ? b.days : [0, 1, 2, 3, 4, 5, 6]).join(',');
          if (!byDays.has(key)) byDays.set(key, []);
          byDays.get(key).push(b);
        }
        if (!byDays.size) byDays.set('0,1,2,3,4,5,6', []);

        const graphs = [...byDays.entries()].map(([dayKey, list], idx) => {
          const sorted = [...list].sort((a, b) => toMin(a.start) - toMin(b.start));
          const points = [{ x: 0, y: defaultMinY }];
          for (const b of sorted) {
            const s = toMin(b.start), e = toMin(b.end);
            if (e <= s) continue;
            points.push({ x: Math.max(0, s - 1), y: defaultMinY }, { x: s, y: defaultMaxY }, { x: Math.max(s, e - 1), y: defaultMaxY }, { x: e, y: defaultMinY });
          }
          points.push({ x: 1440, y: defaultMinY });
          return {
            id: `graph_${idx + 1}`,
            label: `Schedule ${idx + 1}`,
            weekdays: dayKey.split(',').map(Number),
            attribute: null,
            mode: 'step',
            min_y: defaultMinY,
            max_y: defaultMaxY,
            x_snap: null,
            y_snap: 0,
            step_to_zero: false,
            x_axis_type: 'time',
            x_axis_entity: null,
            x_axis_min: null,
            x_axis_max: null,
            x_axis_unit: null,
            points
          };
        });

        try {
          await this._hass.callService('universal_scheduler', 'set_schedule_config', {
            entity_id: entityId,
            target_entity: entityId,
            domain: existingCfg?.domain || dom,
            name: existingCfg?.name || friendly,
            update_interval: existingCfg?.update_interval ?? 300,
            enabled,
            graphs_per_row: existingCfg?.graphs_per_row || 1,
            graphs,
            override_behavior: existingCfg?.override_behavior || 'none',
            override_duration: existingCfg?.override_duration || 3600
          });
          existingCfg = { ...(existingCfg || {}), enabled, graphs };
          this._haptic('success');
          this._toast('Schedule saved');
          renderEditor();
        } catch (err) {
          this._toast(this._t('Error: {error}', { error: err?.message || err }), true);
        }
      });
    };

    const hasSched = Boolean(existingCfg && (existingCfg.graphs?.length || existingCfg.points?.length));
    if (!hasSched) renderEmpty();
    else renderEditor();
  },

  async _mountVacuumScheduler(container, entityId) {
    if (!container || !entityId || !this._hass) return;
    container.innerHTML = '<div class="sub-lbl" style="padding:12px;text-align:center;">Loading schedule…</div>';

    try {
    const tile = this._activeModalTile?.entity === entityId ? this._activeModalTile : { entity: entityId };
    const st = this._hass.states[entityId];
    const re = this._hass.entities?.[entityId];
    const cleanAreaFeature = 1 << 14;
    const features = Number(st?.attributes?.supported_features ?? re?.supported_features ?? 0);
    const supportsCleanArea = (features & cleanAreaFeature) !== 0;

    let rooms = [];
    if (supportsCleanArea) {
      let mapping = this._vacAreaMapCache?.[entityId]?.mapping ?? re?.options?.vacuum?.area_mapping;
      if (!mapping) {
        try {
          const entry = await Promise.race([
            this._hass.callWS({ type: 'config/entity_registry/get', entity_id: entityId }),
            new Promise(r => setTimeout(() => r(null), 2500))
          ]);
          mapping = entry?.options?.vacuum?.area_mapping || null;
          if (!this._vacAreaMapCache) this._vacAreaMapCache = {};
          this._vacAreaMapCache[entityId] = { loading: false, mapping };
        } catch { }
        if (!container.isConnected) return;
      }
      const areas = this._hass.areas || {};
      const areaIds = mapping && typeof mapping === 'object'
        ? Object.entries(mapping).filter(([, v]) => !Array.isArray(v) || v.length).map(([k]) => k)
        : Object.keys(areas);
      rooms = areaIds
        .map(aid => ({ id: String(aid), name: String(areas[aid]?.name || aid) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } else {
      rooms = this._getVacuumRooms(tile).map(r => ({ id: String(r.id), name: String(r.name) }));
    }

    const slug = entityId.replace(/^vacuum\./, '').replace(/[^a-z0-9_]/gi, '_');
    const idPrefix = `ahgc_vac_sched_${slug}_`;
    const dayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const vacName = st?.attributes?.friendly_name || slug;

    let adding = false;
    let draft = { time: '09:00', days: [0, 1, 2, 3, 4], rooms: [], onlyAway: false, awayMode: 'cancel' };

    const getSchedules = () => Object.values(this._hass.states || {})
      .filter(s => s.entity_id.startsWith('automation.') && String(s.attributes?.id || '').startsWith(idPrefix))
      .sort((a, b) => (a.attributes?.friendly_name || a.entity_id).localeCompare(b.attributes?.friendly_name || b.entity_id));

    const render = () => {
      const list = getSchedules();
      container.innerHTML = `
        <div class="bsched-wrap">
          <div class="bsched-hdr">
            <div class="sub-lbl" style="font-weight:700;">Room cleaning schedules</div>
            <button type="button" class="pill-action ${adding ? '' : 'on'}" data-vs-toggle-add="1">${adding ? 'Cancel' : '+ Add schedule'}</button>
          </div>
          ${adding ? `
            <div class="modal-row" style="gap:10px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <input type="time" class="bsched-time" data-vs-time="1" value="${draft.time}">
                <div class="bsched-days">
                  ${dayLabels.map((dl, di) => `<button type="button" class="bsched-day ${draft.days.includes(di) ? 'on' : ''}" data-vs-day="${di}">${dl}</button>`).join('')}
                </div>
              </div>
              ${rooms.length ? `
                <div class="vac-rooms" style="justify-content:flex-start;margin-top:0;">
                  ${rooms.map(r => `<button type="button" class="vac-room-btn ${draft.rooms.includes(r.id) ? 'sel' : ''}" data-vs-room="${this._esc(r.id)}">${this._esc(r.name)}</button>`).join('')}
                </div>
                ${!draft.rooms.length ? '<div class="sub-lbl" style="font-size:11px;">Whole home (no rooms selected)</div>' : ''}
              ` : '<div class="sub-lbl" style="font-size:11px;">Whole home</div>'}
              <label class="ios-row" style="margin:0;">
                <span>Only when everyone is away</span>
                <input type="checkbox" class="ios-chk" data-vs-away="1" ${draft.onlyAway ? 'checked' : ''}>
              </label>
              ${draft.onlyAway ? `
                <div class="seg-ctrl">
                  <button type="button" class="seg-btn ${draft.awayMode === 'cancel' ? 'active' : ''}" data-vs-away-mode="cancel">Cancel if home</button>
                  <button type="button" class="seg-btn ${draft.awayMode === 'wait' ? 'active' : ''}" data-vs-away-mode="wait">Wait until away</button>
                </div>
              ` : ''}
              <div class="btn-row">
                <button type="button" class="pill-action on" style="flex:1;" data-vs-save="1">Save</button>
              </div>
            </div>
          ` : ''}
          <div class="bsched-list">
            ${list.length ? list.map(a => {
              const aid = a.attributes?.id || '';
              return `
                <div class="modal-row">
                  <div class="modal-row-top" style="justify-content:space-between;gap:8px;">
                    <div style="min-width:0;">
                      <div class="modal-row-name">${this._esc(a.attributes?.friendly_name || a.entity_id)}</div>
                    </div>
                    <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
                      <button type="button" class="q-btn" data-vs-run="${this._esc(a.entity_id)}" title="Run">▶</button>
                      <button type="button" class="q-btn" data-vs-del="${this._esc(aid)}" style="color:#ff453a;" title="Delete">✕</button>
                      <input type="checkbox" class="ios-chk" data-vs-en="${this._esc(a.entity_id)}" ${a.state === 'on' ? 'checked' : ''}>
                    </div>
                  </div>
                </div>`;
            }).join('') : (!adding ? '<div class="sub-lbl" style="text-align:center;padding:16px 0;">No cleaning schedules yet.</div>' : '')}
          </div>
        </div>`;

      container.querySelector('[data-vs-toggle-add]')?.addEventListener('click', () => {
        adding = !adding;
        render();
      });
      container.querySelector('[data-vs-time]')?.addEventListener('change', e => { draft.time = e.target.value || '09:00'; });
      container.querySelectorAll('[data-vs-day]').forEach(b => b.addEventListener('click', () => {
        const d = Number(b.dataset.vsDay);
        draft.days = draft.days.includes(d) ? draft.days.filter(x => x !== d) : [...draft.days, d].sort();
        b.classList.toggle('on', draft.days.includes(d));
      }));
      container.querySelectorAll('[data-vs-room]').forEach(b => b.addEventListener('click', () => {
        const rid = b.dataset.vsRoom;
        draft.rooms = draft.rooms.includes(rid) ? draft.rooms.filter(x => x !== rid) : [...draft.rooms, rid];
        render();
      }));
      container.querySelector('[data-vs-away]')?.addEventListener('change', e => {
        draft.onlyAway = e.target.checked;
        render();
      });
      container.querySelectorAll('[data-vs-away-mode]').forEach(b => b.addEventListener('click', () => {
        draft.awayMode = b.dataset.vsAwayMode;
        render();
      }));

      container.querySelector('[data-vs-save]')?.addEventListener('click', async () => {
        const days = draft.days.length ? draft.days : [0, 1, 2, 3, 4, 5, 6];
        const selRooms = rooms.filter(r => draft.rooms.includes(r.id));
        const roomLabel = selRooms.length ? selRooms.map(r => r.name).join(', ') : this._t('Whole home');
        const daysLabel = days.length === 7 ? this._t('Always') : days.map(d => this._t(dayLabels[d])).join(', ');
        const id = `${idPrefix}${Date.now()}`;
        const runnerId = `ahgc_vac_runner_${slug}`;

        try {
          await this._hass.callApi('POST', `config/script/config/${runnerId}`, {
            alias: `🧹 Queue Runner (${vacName})`,
            description: `AHGC_VAC_RUNNER:${entityId}`,
            mode: 'queued',
            max: 10,
            icon: 'mdi:robot-vacuum',
            sequence: [
              {
                wait_template: `{{ states('${entityId}') in ['docked', 'idle'] }}`,
                timeout: { hours: 4 },
                continue_on_timeout: false
              },
              {
                if: [{ condition: 'template', value_template: `{{ (only_away | default(false)) and (states('zone.home') | int(0) > 0) }}` }],
                then: [{
                  choose: [{
                    conditions: [{ condition: 'template', value_template: `{{ (away_mode | default('cancel')) == 'wait' }}` }],
                    sequence: [{
                      wait_template: `{{ states('zone.home') | int(0) == 0 and states('${entityId}') in ['docked', 'idle'] }}`,
                      timeout: { hours: 8 },
                      continue_on_timeout: false
                    }]
                  }],
                  default: [{ stop: 'Home occupied' }]
                }]
              },
              {
                choose: [
                  {
                    conditions: [{ condition: 'template', value_template: `{{ job_mode == 'clean_area' }}` }],
                    sequence: [{
                      action: 'vacuum.clean_area',
                      target: { entity_id: entityId },
                      data: { cleaning_area_id: '{{ areas }}' }
                    }]
                  },
                  {
                    conditions: [{ condition: 'template', value_template: `{{ job_mode == 'dreame_segment' }}` }],
                    sequence: [{
                      action: 'dreame_vacuum.vacuum_clean_segment',
                      target: { entity_id: entityId },
                      data: { segments: '{{ segments }}' }
                    }]
                  }
                ],
                default: [{ action: 'vacuum.start', target: { entity_id: entityId } }]
              },
              {
                wait_template: `{{ states('${entityId}') not in ['docked', 'idle'] }}`,
                timeout: { seconds: 30 },
                continue_on_timeout: true
              },
              {
                wait_template: `{{ states('${entityId}') in ['docked', 'idle', 'error', 'unavailable'] }}`,
                timeout: { hours: 4 },
                continue_on_timeout: true
              }
            ]
          });
        } catch (e) {
          this._toast(this._t('Error ({value})', { value: e?.status_code || this._t('Admin permissions required') }), true);
          return;
        }

        const runnerVars = { only_away: Boolean(draft.onlyAway), away_mode: draft.awayMode };
        if (selRooms.length && supportsCleanArea) {
          runnerVars.job_mode = 'clean_area';
          runnerVars.areas = selRooms.map(r => r.id);
        } else if (selRooms.length) {
          const segs = selRooms.map(r => Number(r.id)).filter(n => !Number.isNaN(n));
          runnerVars.job_mode = 'dreame_segment';
          runnerVars.segments = segs.length === 1 ? segs[0] : segs;
        } else {
          runnerVars.job_mode = 'start';
        }

        const conditions = days.length < 7 ? [{ condition: 'time', weekday: days.map(d => dayKeys[d]) }] : [];
        const actions = [];
        let awayTag = '';
        if (draft.onlyAway) {
          if (draft.awayMode === 'wait') {
            awayTag = ` · ${this._t('Wait until away')}`;
            actions.push({
              if: [{ condition: 'numeric_state', entity_id: 'zone.home', above: 0 }],
              then: [{
                wait_for_trigger: [{ platform: 'state', entity_id: 'zone.home', to: '0' }],
                timeout: { hours: 8 },
                continue_on_timeout: false
              }]
            });
          } else {
            awayTag = ` · ${this._t('Away')}`;
            conditions.push({ condition: 'state', entity_id: 'zone.home', state: '0' });
          }
        }
        actions.push({
          action: 'script.turn_on',
          target: { entity_id: `script.${runnerId}` },
          data: { variables: runnerVars }
        });

        const ok = await this._saveAutomationConfig(id, {
          id,
          alias: `🧹 ${draft.time} · ${daysLabel} · ${roomLabel}${awayTag} (${vacName})`,
          description: `AHGC_VAC_SCHED:${entityId}`,
          mode: 'single',
          trigger: [{ platform: 'time', at: `${draft.time}:00` }],
          condition: conditions,
          action: actions
        });
        if (ok) {
          adding = false;
          draft = { time: '09:00', days: [0, 1, 2, 3, 4], rooms: [], onlyAway: false, awayMode: 'cancel' };
          this._toast('Vacuum schedule saved');
          setTimeout(() => { if (container.isConnected) render(); }, 800);
        }
      });

      container.querySelectorAll('[data-vs-en]').forEach(chk => chk.addEventListener('change', () => {
        this._call('automation', chk.checked ? 'turn_on' : 'turn_off', { entity_id: chk.dataset.vsEn });
      }));
      container.querySelectorAll('[data-vs-run]').forEach(b => b.addEventListener('click', () => {
        this._haptic('light');
        this._call('automation', 'trigger', { entity_id: b.dataset.vsRun });
        this._toast('Room cleaning started');
      }));
      container.querySelectorAll('[data-vs-del]').forEach(b => b.addEventListener('click', async () => {
        await this._deleteAutomationConfig(b.dataset.vsDel);
        setTimeout(() => { if (container.isConnected) render(); }, 800);
      }));
    };

    render();
    } catch (err) {
      if (container.isConnected) {
        container.innerHTML = `<div class="vac-alert">${this._esc(err?.message || String(err))}</div>`;
      }
    }
  },

  async _mountUniversalRemote(container, cfg) {
    if (!container || !cfg || !this._hass) return;
    const key = JSON.stringify(cfg);
    if (container.dataset.mountedRemote === key && container.firstElementChild) {
      container.firstElementChild.hass = this._hass;
      return;
    }
    container.dataset.mountedRemote = key;
    container.innerHTML = '';
    const fullCfg = { type: 'custom:universal-remote-card', ...cfg };
    try {
      let card;
      if (window.loadCardHelpers) {
        const helpers = await window.loadCardHelpers();
        card = helpers.createCardElement(fullCfg);
      } else {
        card = document.createElement('universal-remote-card');
        if (typeof card.setConfig === 'function') card.setConfig(fullCfg);
      }
      card.style.cssText = 'display:block;width:100%;--ha-card-background:transparent;--ha-card-border-width:0;--ha-card-box-shadow:none;';
      card.hass = this._hass;
      if (container.isConnected) container.appendChild(card);
    } catch {
      container.innerHTML = '<div class="sub-lbl">Universal Remote Card is unavailable</div>';
    }
  },
});
Object.assign(AppleHomeGridCard.prototype, {
  _getHuePalette(sceneEntityId, sceneState) {
    if (Array.isArray(this._prefs.sceneColors?.[sceneEntityId]) && this._prefs.sceneColors[sceneEntityId].length) {
      return this._prefs.sceneColors[sceneEntityId];
    }
    const key = `${sceneEntityId} ${sceneState?.attributes?.friendly_name || ''}`.toLowerCase();
    const presets = [
      [/savann|sunset|sonnenuntergang/, ['#ff5e3a', '#ff9500', '#c83e82', '#ffd60a']],
      [/tropen|tropical|twilight/, ['#ff6b9d', '#7b2cbf', '#3a86ff', '#ff9f1c']],
      [/nordlicht|arctic|aurora/, ['#00f5d4', '#00bbf9', '#7209b7', '#4cc9f0']],
      [/frühling|fruhling|spring|blossom|blüte/, ['#ff8fab', '#ffb3c6', '#cdb4db', '#ffc8dd']],
      [/soho/, ['#ff007f', '#7928ca', '#ff8c00', '#3a0ca3']],
      [/tokyo/, ['#ff2a85', '#00e5ff', '#9d4edd', '#ffbe0b']],
      [/honolulu/, ['#ff5400', '#ff0054', '#390099', '#ffbd00']],
      [/galax|cosmos|weltraum/, ['#3c096c', '#7b2cbf', '#4cc9f0', '#f72585']],
      [/sonnenaufgang|sunrise|morgen|morning/, ['#ff9e00', '#ffd166', '#ff6b6b', '#fff1d0']],
      [/kamin|fire|lagerfeuer/, ['#ff4800', '#ff7900', '#ffb703', '#9d0208']],
      [/ozean|ocean|meer|lagoon/, ['#0077b6', '#00b4d8', '#90e0ef', '#023e8a']],
      [/wald|forest|dschungel|jungle/, ['#2d6a4f', '#52b788', '#95d5b2', '#d8f3dc']],
      [/entspann|relax/, ['#ffb347', '#ff8c42', '#ffd89b', '#e07a5f']],
      [/lesen|read/, ['#fff1d0', '#ffe4a8', '#ffd27d', '#fff8e7']],
      [/konzentrier|concentrat/, ['#e0f2fe', '#bae6fd', '#f8fafc', '#93c5fd']],
      [/energie|energiz/, ['#dbeafe', '#93c5fd', '#ffffff', '#60a5fa']],
      [/gedimmt|dimmed/, ['#c97b36', '#8c5319', '#e29d52', '#5c3317']],
      [/nacht|night/, ['#4a2511', '#8a4b08', '#26140c', '#c97b36']],
      [/hell|bright/, ['#fffdf5', '#ffefc2', '#ffe399', '#ffffff']],
      [/kino|movie|tv|film/, ['#1d3557', '#457b9d', '#7209b7', '#2b2d42']],
      [/party|disco/, ['#ff006e', '#8338ec', '#3a86ff', '#ffbe0b']],
      [/romant|love|liebe/, ['#e63946', '#ff758f', '#c9184a', '#ffb3c1']]
    ];
    for (const [rx, cols] of presets) if (rx.test(key)) return cols;

    const ents = sceneState?.attributes?.entity_id;
    if (Array.isArray(ents)) {
      const rgbList = ents.map(e => this._hass?.states[e]?.attributes?.rgb_color).filter(c => Array.isArray(c) && c.length === 3).map(c => `rgb(${c[0]},${c[1]},${c[2]})`);
      if (rgbList.length >= 2) return rgbList.slice(0, 4);
      if (rgbList.length === 1) return [rgbList[0], '#ffd28a', rgbList[0]];
    }
    let h = 0;
    for (let i = 0; i < sceneEntityId.length; i++) h = (h * 31 + sceneEntityId.charCodeAt(i)) % 360;
    return [`hsl(${h},85%,62%)`, `hsl(${(h + 45) % 360},85%,58%)`, `hsl(${(h + 110) % 360},80%,55%)`, `hsl(${(h + 25) % 360},90%,70%)`];
  },

  _resolveOrbColor(c) {
    if (!c) return '#ff9f0a';
    const m = String(c).match(/^(\d{4})K$/i);
    if (m && this._kelvinToCss) return this._kelvinToCss(Number(m[1]));
    return c;
  },

  _hueOrbStyle(colors) {
    const resolved = (colors || []).map(c => this._resolveOrbColor(c));
    const c = resolved.length >= 3 ? resolved : [resolved[0] || '#ff9f0a', resolved[1] || '#ff5e3a', resolved[0] || '#ffd60a'];
    return `background: conic-gradient(from 40deg, ${c.join(', ')}, ${c[0]}); box-shadow: 0 0 10px ${c[0]}44;`;
  },

  _parseDynMeta(sc) {
    const desc = String(sc?.attributes?.description || '');
    if (!desc.startsWith('AHGC_DYN:')) return null;
    const parts = desc.split(':');
    if (parts[1] === 'effect' && parts.length >= 4) {
      return { kind: 'effect', effect: parts[2], lights: parts.slice(3).join(':').split(',').map(s => s.trim()).filter(Boolean) };
    }
    return {
      kind: parts[1] || 'cycle',
      effect: '',
      lights: (parts[2] || '').split(',').map(s => s.trim()).filter(Boolean)
    };
  },

  _getSceneDirectLights(sc) {
    if (!sc) return [];
    const dyn = this._parseDynMeta(sc);
    if (dyn?.lights?.length) return dyn.lights;
    return (Array.isArray(sc.attributes?.entity_id) ? sc.attributes.entity_id : []).filter(e => e.startsWith('light.'));
  },

  _getSceneAreaId(sc) {
    if (!sc || !this._hass) return null;
    const direct = this._getEntityAreaId(sc.entity_id);
    if (direct) return direct;
    const areasList = Object.values(this._hass.areas || {});
    const grp = String(sc.attributes?.group_name || '').trim().toLowerCase();
    if (grp) {
      const hit = areasList.find(a => String(a.name || '').trim().toLowerCase() === grp);
      if (hit?.area_id) return hit.area_id;
    }
    const ents = this._getSceneDirectLights(sc);
    if (ents.length) {
      const areas = new Set(ents.map(e => this._getEntityAreaId(e)).filter(Boolean));
      if (areas.size === 1) return [...areas][0];
    }
    const fnLow = String(sc.attributes?.friendly_name || '').trim().toLowerCase();
    if (fnLow) {
      const byPrefix = areasList
        .filter(a => a.name && fnLow.startsWith(String(a.name).trim().toLowerCase() + ' '))
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (byPrefix?.area_id) return byPrefix.area_id;
    }
    return null;
  },

  _getSceneLights(sc) {
    if (!sc || !this._hass) return [];
    const direct = this._getSceneDirectLights(sc);
    if (direct.length) return direct;
    const areaId = this._getSceneAreaId(sc);
    if (!areaId) return [];
    const reg = this._hass.entities || {};
    return Object.keys(this._hass.states).filter(e =>
      e.startsWith('light.') && !reg[e]?.disabled_by && !reg[e]?.hidden_by && this._getEntityAreaId(e) === areaId
    );
  },

  _sameSceneScope(scA, scB) {
    const areaA = this._getSceneAreaId(scA), areaB = this._getSceneAreaId(scB);
    if (areaA && areaB) return areaA === areaB;
    const lA = this._getSceneLights(scA), lB = this._getSceneLights(scB);
    if (lA.length && lB.length) return lA.some(l => lB.includes(l));
    if ((scA.entity_id.startsWith('script.ahgc_dyn_') && !lA.length && !areaA) ||
      (scB.entity_id.startsWith('script.ahgc_dyn_') && !lB.length && !areaB)) return true;
    return !areaA && !areaB && !lA.length && !lB.length;
  },

  _getSceneTimestamp(sc) {
    if (!sc) return 0;
    const eid = sc.entity_id;
    if (eid.startsWith('script.ahgc_dyn_')) {
      const p = Date.parse(sc.last_changed || '');
      return Math.max(Number.isNaN(p) ? 0 : p, this._recentDynTs?.[eid] || 0);
    }
    const p = Date.parse(sc.state || '');
    return Math.max(Number.isNaN(p) ? 0 : p, this._recentSceneTs?.[eid] || 0);
  },

  _matchesSceneSnapshot(sc, lights) {
    const snap = this._sceneActualStates?.[sc.entity_id];
    if (!snap || !lights.length) return false;
    let checked = 0;
    for (const lEid of lights) {
      const exp = snap[lEid], lst = this._hass.states[lEid];
      if (!exp || !lst) continue;
      checked++;
      if (exp.state !== lst.state) return false;
      if (exp.state === 'on') {
        if (Array.isArray(exp.rgb) && Array.isArray(lst.attributes?.rgb_color)) {
          const r = lst.attributes.rgb_color;
          if (Math.hypot(exp.rgb[0] - r[0], exp.rgb[1] - r[1], exp.rgb[2] - r[2]) > 45) return false;
        } else if (exp.kelvin && lst.attributes?.color_temp_kelvin) {
          if (Math.abs(exp.kelvin - Number(lst.attributes.color_temp_kelvin)) > 400) return false;
        }
      }
    }
    return checked > 0;
  },

  _isSceneActive(sc) {
    if (!sc || !this._hass) return false;
    const eid = sc.entity_id;
    if (eid.startsWith('script.ahgc_dyn_')) {
      if (sc.state === 'on') return true;
      const dyn = this._parseDynMeta(sc);
      if (dyn?.kind === 'effect' && dyn.effect && dyn.lights.length) {
        return dyn.lights.some(l => {
          const st = this._hass.states[l];
          return st?.state === 'on' && st.attributes?.effect === dyn.effect;
        });
      }
      return false;
    }

    const lights = this._getSceneLights(sc);
    const onLights = lights.filter(e => this._hass.states[e]?.state === 'on');
    if (lights.length && !onLights.length) return false;

    for (const other of Object.values(this._hass.states)) {
      if (!other.entity_id.startsWith('script.ahgc_dyn_')) continue;
      if (this._isSceneActive(other) && this._sameSceneScope(sc, other)) return false;
    }

    if (sc.attributes?.is_dynamic === true || ['static', 'dynamic_palette'].includes(sc.attributes?.status)) {
      return true;
    }

    const areaId = this._getSceneAreaId(sc);
    const areaName = areaId ? String(this._hass.areas?.[areaId]?.name || '').trim().toLowerCase() : '';
    const fnLow = String(sc.attributes?.friendly_name || '').trim().toLowerCase();
    const shortFn = (areaName && fnLow.startsWith(areaName + ' ')) ? fnLow.slice(areaName.length + 1).trim() : '';
    const names = [...new Set([fnLow, shortFn, String(sc.attributes?.name || '').trim().toLowerCase()].filter(Boolean))];
    if (names.length) {
      for (const [sid, sst] of Object.entries(this._hass.states)) {
        if ((!sid.startsWith('sensor.') && !sid.startsWith('select.')) || !/scene|szene/i.test(sid)) continue;
        if (areaId && this._getEntityAreaId(sid) && this._getEntityAreaId(sid) !== areaId) continue;
        const val = String(sst.state || '').trim().toLowerCase();
        if (val && names.includes(val)) return true;
      }
    }

    const scTs = this._getSceneTimestamp(sc);
    if (!scTs) return this._matchesSceneSnapshot(sc, lights);

    for (const other of Object.values(this._hass.states)) {
      if (!other.entity_id.startsWith('scene.') || other.entity_id === eid) continue;
      if (!this._sameSceneScope(sc, other)) continue;
      if (this._getSceneTimestamp(other) > scTs) return false;
    }

    const maxLightChanged = onLights.reduce((mx, lEid) => {
      const t = Date.parse(this._hass.states[lEid]?.last_changed || '');
      return Number.isNaN(t) ? mx : Math.max(mx, t);
    }, 0);

    if (maxLightChanged && maxLightChanged - scTs > 10000) {
      return this._matchesSceneSnapshot(sc, lights);
    }

    return true;
  },

  _stopDynForLights(lightIds = []) {
    if (!this._hass || !lightIds?.length) return;
    const targetSet = new Set(lightIds);
    for (const st of Object.values(this._hass.states)) {
      const eid = st.entity_id;
      if (!eid.startsWith('script.ahgc_dyn_')) continue;
      const dynLights = this._getSceneLights(st);
      if (dynLights.length && !dynLights.some(l => targetSet.has(l))) continue;
      if (st.state === 'on') this._call('script', 'turn_off', { entity_id: eid });
      const dyn = this._parseDynMeta(st);
      if (dyn?.kind === 'effect' && dyn.lights.length) {
        const activeEff = dyn.lights.filter(l => targetSet.has(l) && this._hass.states[l]?.attributes?.effect && this._hass.states[l]?.attributes?.effect !== 'none');
        if (activeEff.length) this._call('light', 'turn_on', { entity_id: activeEff, effect: 'none' });
      }
    }
  },

  _stopOverlappingDynEffects(targetSc, excludeId = null) {
    if (!this._hass) return;
    for (const st of Object.values(this._hass.states)) {
      const eid = st.entity_id;
      if (!eid.startsWith('script.ahgc_dyn_') || eid === excludeId) continue;
      if (targetSc && !this._sameSceneScope(targetSc, st)) continue;
      if (st.state === 'on') {
        this._call('script', 'turn_off', { entity_id: eid });
      }
      const dyn = this._parseDynMeta(st);
      if (dyn?.kind === 'effect' && dyn.lights.length) {
        const activeEffLights = dyn.lights.filter(l => this._hass.states[l]?.attributes?.effect && this._hass.states[l]?.attributes?.effect !== 'none');
        if (activeEffLights.length) this._call('light', 'turn_on', { entity_id: activeEffLights, effect: 'none' });
      }
    }
  },

  _captureSceneColors(sceneEntityId, delayMs = 4000) {
    if (!sceneEntityId || !this._hass) return;
    if (!this._sceneCaptureTimers) this._sceneCaptureTimers = {};
    clearTimeout(this._sceneCaptureTimers[sceneEntityId]);
    this._sceneCaptureTimers[sceneEntityId] = setTimeout(() => {
      const sc = this._hass?.states?.[sceneEntityId];
      if (!sc) return;
      let rawLights = this._getSceneLights(sc);
      if (!rawLights.length && this._activeTab?.startsWith('area_')) {
        const aid = this._activeTab.slice(5);
        const reg = this._hass.entities || {};
        rawLights = Object.keys(this._hass.states).filter(e =>
          e.startsWith('light.') && !reg[e]?.disabled_by && !reg[e]?.hidden_by && this._getEntityAreaId(e) === aid
        );
      }
      if (!rawLights.length) return;

      const lights = [];
      const seenLights = new Set();
      for (const eid of rawLights) {
        const members = this._hass.states[eid]?.attributes?.entity_id;
        if (Array.isArray(members) && members.some(m => m.startsWith('light.'))) {
          for (const m of members) {
            if (m.startsWith('light.') && !seenLights.has(m)) { seenLights.add(m); lights.push(m); }
          }
        } else if (!seenLights.has(eid)) {
          seenLights.add(eid);
          lights.push(eid);
        }
      }

      const toHex = rgb => this._rgbToHex ? this._rgbToHex(rgb) : '#' + rgb.map(x => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('');
      const seen = new Set();
      const cols = [];
      if (!this._sceneActualStates) this._sceneActualStates = {};
      const snap = {};
      for (const eid of lights) {
        const st = this._hass.states[eid];
        if (!st) continue;
        const a = st.attributes || {};
        let rgb = null;
        if (Array.isArray(a.rgb_color) && a.rgb_color.length === 3) rgb = [...a.rgb_color];
        else if (Array.isArray(a.rgbw_color) && a.rgbw_color.length >= 3) rgb = a.rgbw_color.slice(0, 3);
        else if (Array.isArray(a.rgbww_color) && a.rgbww_color.length >= 3) rgb = a.rgbww_color.slice(0, 3);
        else if (Array.isArray(a.hs_color) && a.hs_color.length === 2 && this._hsvToRgb) {
          rgb = this._hsvToRgb(Number(a.hs_color[0]), Math.max(0, Math.min(1, Number(a.hs_color[1]) / 100)), 1);
        }
        snap[eid] = {
          state: st.state,
          rgb,
          kelvin: a.color_temp_kelvin ? Number(a.color_temp_kelvin) : null,
          brightness: a.brightness != null ? Number(a.brightness) : null
        };
        if (st.state !== 'on') continue;
        let hex = null;
        if (rgb) {
          hex = toHex(rgb);
        } else if (snap[eid].kelvin && this._kelvinToCss) {
          const m = this._kelvinToCss(snap[eid].kelvin).match(/\d+/g);
          if (m && m.length === 3) hex = toHex(m.map(Number));
        }
        if (hex && !seen.has(hex)) {
          seen.add(hex);
          cols.push(hex);
          if (cols.length >= 4) break;
        }
      }
      this._sceneActualStates[sceneEntityId] = snap;
      if (!cols.length) return;
      const palette = cols.length === 1 ? [cols[0], cols[0], cols[0]] : cols;
      if (!this._prefs.sceneColors) this._prefs.sceneColors = {};
      if (JSON.stringify(this._prefs.sceneColors[sceneEntityId]) !== JSON.stringify(palette)) {
        this._prefs.sceneColors[sceneEntityId] = palette;
        this._savePrefs();
      }
      const c = palette.length >= 3 ? palette : [palette[0], palette[1] || palette[0], palette[0]];
      const bg = `conic-gradient(from 40deg, ${c.join(', ')}, ${c[0]})`;
      const shadow = `0 0 10px ${c[0]}44`;
      this.shadowRoot?.querySelectorAll(`[data-scene="${sceneEntityId}"] .hue-orb, [data-modal-scene="${sceneEntityId}"] .hue-orb, [data-sb-orb="${sceneEntityId}"]`).forEach(orb => {
        if (!orb.querySelector('img')) {
          orb.style.background = bg;
          orb.style.boxShadow = shadow;
        }
      });
    }, delayMs);
  },

  _getScenes(tabId = null) {
    if (!this._hass) return [];
    const hidden = new Set([...(this._config.hide_scenes || []), ...(this._prefs.hiddenScenes || [])]);
    return Object.values(this._hass.states)
      .filter(s => {
        const isSc = s.entity_id.startsWith('scene.') || s.entity_id.startsWith('script.ahgc_dyn_');
        if (!isSc || hidden.has(s.entity_id)) return false;
        if (!tabId) return true;
        const scArea = this._getSceneAreaId(s);
        if (tabId === 'all') return scArea === null;
        if (tabId.startsWith('area_')) return scArea === tabId.slice(5);
        return false;
      })
      .sort((a, b) => (a.attributes?.friendly_name || a.entity_id).localeCompare(b.attributes?.friendly_name || b.entity_id));
  },

  _extractImageColors(file, maxColors = 8) {
    return new Promise(resolve => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const size = 64;
          const cv = document.createElement('canvas');
          cv.width = size;
          cv.height = size;
          const ctx = cv.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, size, size);
          const data = ctx.getImageData(0, 0, size, size).data;

          const buckets = new Map();
          const allBuckets = new Map();
          const add = (map, r, g, b) => {
            const key = `${r >> 5},${g >> 5},${b >> 5}`;
            let bkt = map.get(key);
            if (!bkt) { bkt = { r: 0, g: 0, b: 0, n: 0 }; map.set(key, bkt); }
            bkt.r += r; bkt.g += g; bkt.b += b; bkt.n++;
          };

          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 128) continue;
            const r = data[i], g = data[i + 1], b = data[i + 2];
            add(allBuckets, r, g, b);
            const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
            if (mx < 35 || mn > 235) continue;
            add(buckets, r, g, b);
          }

          const src = buckets.size >= 2 ? buckets : allBuckets;
          const ranked = [...src.values()].map(b => {
            const r = b.r / b.n, g = b.g / b.n, bl = b.b / b.n;
            const sat = Math.max(r, g, bl) - Math.min(r, g, bl);
            return { rgb: [r, g, bl], score: b.n * (1 + sat / 65) };
          }).sort((a, b) => b.score - a.score);

          const picked = [];
          for (const item of ranked) {
            const far = picked.every(p => Math.hypot(p[0] - item.rgb[0], p[1] - item.rgb[1], p[2] - item.rgb[2]) >= 58);
            if (far) picked.push(item.rgb);
            if (picked.length >= maxColors) break;
          }
          if (picked.length < 2) {
            for (const item of ranked) {
              if (!picked.includes(item.rgb)) picked.push(item.rgb);
              if (picked.length >= Math.min(2, ranked.length)) break;
            }
          }

          const toHex = rgb => this._rgbToHex
            ? this._rgbToHex(rgb)
            : '#' + rgb.map(x => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('');
          resolve(picked.map(toHex));
        } catch {
          resolve([]);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve([]); };
      img.src = url;
    });
  },

  _closeSceneBrightnessBar() {
    clearTimeout(this._sceneBriTimer);
    clearTimeout(this._sceneBriSyncTimer);
    if (this._sceneBriOutsideHandler) {
      document.removeEventListener('pointerdown', this._sceneBriOutsideHandler, { capture: true });
      this._sceneBriOutsideHandler = null;
    }
    this.shadowRoot?.querySelector('.scene-bri-bar')?.remove();
  },

  _openSceneBrightnessBar(sc) {
    if (!sc || !this._hass || !this.shadowRoot) return false;
    let lights = this._getSceneLights(sc);
    if (!lights.length && this._activeTab?.startsWith('area_')) {
      const aid = this._activeTab.slice(5);
      const reg = this._hass.entities || {};
      lights = Object.keys(this._hass.states || {}).filter(e =>
        e.startsWith('light.') && !reg[e]?.disabled_by && !reg[e]?.hidden_by && this._getEntityAreaId(e) === aid
      );
    }
    const initInfo = this._getGroupBrightnessInfo(lights);
    if (!initInfo.snap.some(l => l.dimmable)) return false;

    this._closeSceneBrightnessBar();
    this.shadowRoot.querySelector('.toast')?.remove();

    const eid = sc.entity_id;
    const fn = sc.attributes?.friendly_name || eid.split('.')[1];
    const pic = sc.attributes?.entity_picture;
    const cols = this._getHuePalette(eid, sc);
    const isDyn = eid.startsWith('script.ahgc_dyn_');
    const initPct = initInfo.avg > 0 ? initInfo.avg : 100;

    const bar = document.createElement('div');
    bar.className = `scene-bri-bar theme-${this._prefs.theme}`;
    bar.innerHTML = `
      <div class="scene-bri-top">
        <div class="scene-bri-info">
          <div class="hue-orb ${isDyn ? 'is-dyn is-running' : ''}" data-sb-orb="${this._esc(eid)}" style="width:22px;height:22px;${pic ? '' : this._hueOrbStyle(cols)}">${pic ? `<img src="${pic}" alt="">` : ''}</div>
          <span class="scene-bri-name">${this._esc(fn)}</span>
        </div>
        <div class="scene-bri-right">
          <span class="scene-bri-pct" data-sb-pct="1">${initPct}%</span>
          <button type="button" class="scene-bri-close" data-sb-close="1" title="Close">✕</button>
        </div>
      </div>
      <input type="range" min="0" max="100" value="${initPct}" class="scene-bri-slider" style="--val:${initPct}%;" data-sb-sl="1">`;

    const sl = bar.querySelector('[data-sb-sl]');
    const pctEl = bar.querySelector('[data-sb-pct]');
    let snap = initInfo.snap;
    let startAvg = initInfo.avg;
    let dragging = false;
    let lastSend = 0;

    const armDismiss = (ms = 4500) => {
      clearTimeout(this._sceneBriTimer);
      this._sceneBriTimer = setTimeout(() => this._closeSceneBrightnessBar(), ms);
    };

    const setUiVal = v => {
      sl.value = v;
      sl.style.setProperty('--val', `${v}%`);
      pctEl.textContent = v > 0 ? `${v}%` : 'Off';
    };

    this._sceneBriSyncTimer = setTimeout(() => {
      if (!bar.isConnected || dragging) return;
      const settled = this._getGroupBrightnessInfo(lights);
      if (settled.onLights.length) {
        snap = settled.snap;
        startAvg = settled.avg;
        setUiVal(settled.avg);
      }
    }, 1150);

    sl.addEventListener('pointerdown', e => {
      e.stopPropagation();
      dragging = true;
      try { sl.setPointerCapture(e.pointerId); } catch { }
      clearTimeout(this._sceneBriTimer);
    });

    sl.addEventListener('input', e => {
      e.stopPropagation();
      const v = Number(sl.value);
      setUiVal(v);
      const now = Date.now();
      if (now - lastSend >= 140) {
        lastSend = now;
        this._applyProportionalBrightness(snap, startAvg, v);
      }
    });

    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      const v = Number(sl.value);
      this._applyProportionalBrightness(snap, startAvg, v);
      setTimeout(() => {
        if (!bar.isConnected || dragging) return;
        const next = this._getGroupBrightnessInfo(lights);
        if (next.onLights.length) { snap = next.snap; startAvg = next.avg; }
      }, 350);
      armDismiss(4500);
    };

    sl.addEventListener('change', finishDrag);
    sl.addEventListener('pointerup', finishDrag);
    sl.addEventListener('pointercancel', finishDrag);
    bar.addEventListener('pointerdown', e => e.stopPropagation());
    bar.querySelector('[data-sb-close]')?.addEventListener('click', () => this._closeSceneBrightnessBar());

    this._sceneBriOutsideHandler = e => {
      if (!bar.isConnected) { this._closeSceneBrightnessBar(); return; }
      if (!e.composedPath().includes(bar)) this._closeSceneBrightnessBar();
    };
    document.addEventListener('pointerdown', this._sceneBriOutsideHandler, { capture: true });

    this.shadowRoot.appendChild(bar);
    armDismiss(4500);
    return true;
  },

  _activateScene(entityId) {
    if (!entityId || !this._hass) return;
    this._haptic('light');
    const st = this._hass.states[entityId];
    if (entityId.startsWith('script.')) {
      const active = st ? this._isSceneActive(st) : st?.state === 'on';
      if (active) {
        this._call('script', 'turn_off', { entity_id: entityId });
        const dyn = this._parseDynMeta(st);
        if (dyn?.kind === 'effect' && dyn.lights.length) {
          this._call('light', 'turn_on', { entity_id: dyn.lights, effect: 'none' });
        }
        this._closeSceneBrightnessBar();
        this._toast('Effect stopped');
      } else {
        this._stopOverlappingDynEffects(st, entityId);
        if (!this._recentDynTs) this._recentDynTs = {};
        this._recentDynTs[entityId] = Date.now();
        this._call('script', 'turn_on', { entity_id: entityId });
        this._captureSceneColors(entityId, 1800);
        if (!this._openSceneBrightnessBar(st)) this._toast('Effect started');
      }
      this._updateStates?.();
      return;
    }
    this._stopOverlappingDynEffects(st, null);
    if (!this._recentSceneTs) this._recentSceneTs = {};
    this._recentSceneTs[entityId] = Date.now();
    if (this._sceneActualStates) delete this._sceneActualStates[entityId];
    this._call('scene', 'turn_on', { entity_id: entityId });
    this._captureSceneColors(entityId);
    this._updateStates?.();
    if (!this._openSceneBrightnessBar(st)) this._toast('Scene activated');
  },

  async _openSceneModal(sceneEntityId = null) {
    this.shadowRoot.querySelector('.modal-backdrop')?.remove();
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';

    const isEdit = Boolean(sceneEntityId);
    const isEditDyn = Boolean(sceneEntityId?.startsWith('script.ahgc_dyn_'));
    const editSt = sceneEntityId ? this._hass?.states[sceneEntityId] : null;
    const editId = isEdit ? (isEditDyn ? sceneEntityId.slice(7) : (editSt?.attributes?.id || null)) : null;
    const editMeta = isEditDyn ? this._parseDynMeta(editSt) : null;
    let editCfg = null;
    if (editId && this._hass) {
      try { editCfg = await this._hass.callApi('GET', isEditDyn ? `config/script/config/${editId}` : `config/scene/config/${editId}`); } catch { }
    }

    const doms = [['light', 'Lights'], ['switch', 'Switches'], ['cover', 'Covers'], ['climate', 'Climate'], ['media_player', 'Media']];
    const activeDoms = new Set(['light']);
    const allStates = this._hass ? Object.values(this._hass.states) : [];
    const initSelected = isEdit
      ? (isEditDyn
          ? (editMeta?.lights?.length ? editMeta.lights : this._getSceneLights(editSt))
          : (editCfg?.entities ? Object.keys(editCfg.entities) : (Array.isArray(editSt?.attributes?.entity_id) ? editSt.attributes.entity_id : [])))
      : allStates.filter(s => s.entity_id.startsWith('light.') && s.state === 'on').map(s => s.entity_id);
    const selected = new Set(initSelected);
    const initName = isEdit ? (editCfg?.alias || editCfg?.name || editSt?.attributes?.friendly_name || sceneEntityId.split('.')[1]) : '';
    const initColors = isEdit && Array.isArray(this._prefs.sceneColors?.[sceneEntityId]) && this._prefs.sceneColors[sceneEntityId].length >= 2
      ? [...this._prefs.sceneColors[sceneEntityId]]
      : ['#ff5e3a', '#ff9500', '#c83e82', '#3a86ff'];
      const dynPresets = {
        fire: { label: '🔥 Fire', name: 'Fireplace', kind: 'fire', speed: 0.6, stagger: true, colors: ['#ff2a00', '#ff6200', '#ff9500', '#cc1b00'] },
        candle: { label: '🕯️ Candle', kind: 'fire', name: 'Candlelight', speed: 0.9, stagger: true, colors: ['#ff7b00', '#ffa726', '#ff5722', '#ffd180'] },
        fade: { label: '🌈 Fading', name: 'Color gradient', kind: 'fade', speed: 6, stagger: true, colors: ['#ff5e3a', '#ff9500', '#c83e82', '#3a86ff'] },
        aurora: { label: '🌌 Aurora', name: 'Aurora', kind: 'aurora', speed: 5, stagger: true, colors: ['#00f5d4', '#00bbf9', '#7209b7', '#4cc9f0'] },
        pulse: { label: '💓 Breathe', name: 'Breathe', kind: 'pulse', speed: 3, stagger: false, colors: ['#0a84ff', '#bf5af2', '#ff375f'] },
        step: { label: '⚡ Beat', name: 'Party Beat', kind: 'step', speed: 1, stagger: true, colors: ['#ff006e', '#8338ec', '#3a86ff', '#ffbe0b'] }
      };
      const dynModes = [
        ['fade', 'Fading'],
        ['fire', 'Flicker'],
        ['pulse', 'Breathe'],
        ['aurora', 'Wave'],
        ['step', 'Hard'],
        ['effect', 'Device']
      ];
      const whiteTemps = [2200, 2700, 3200, 4000, 5000, 6500];
      const dyn = {
        tab: isEditDyn ? 'dynamic' : 'static',
        kind: editMeta?.kind || 'fade',
        colors: initColors,
        speed: 6,
        brightness: 100,
        staticBri: 0,
        stagger: true,
        effect: editMeta?.effect || ''
      };

      let previewTimer = null;
      let previewSnap = null;
      let previewStep = 0;

      const lightCapInfo = eid => {
        const st = this._hass?.states?.[eid];
        const modes = st?.attributes?.supported_color_modes || [];
        const hasRgb = modes.some(m => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'].includes(m));
        const hasCt = modes.includes('color_temp');
        const hasBri = modes.includes('brightness') || hasRgb || hasCt;
        const minK = Number(st?.attributes?.min_color_temp_kelvin || 2200);
        const maxK = Number(st?.attributes?.max_color_temp_kelvin || 6500);
        const tag = hasRgb ? 'RGB' : (hasCt ? 'CWW' : (hasBri ? 'Dim' : 'On/Off'));
        return { hasRgb, hasCt, hasBri, minK, maxK, tag };
      };

      const stopPreview = (restore = true) => {
        if (previewTimer) { clearInterval(previewTimer); previewTimer = null; }
        if (restore && previewSnap && this._hass) {
          for (const [eid, prev] of Object.entries(previewSnap)) {
            if (prev.state === 'off') this._call('light', 'turn_off', { entity_id: eid });
            else {
              const d = { entity_id: eid };
              if (prev.brightness != null) d.brightness = prev.brightness;
              if (prev.color_mode === 'color_temp' && prev.kelvin) d.color_temp_kelvin = prev.kelvin;
              else if (Array.isArray(prev.rgb)) d.rgb_color = prev.rgb;
              this._call('light', 'turn_on', d);
            }
          }
          previewSnap = null;
        }
        const btn = modal.querySelector('[data-dyn-preview]');
        if (btn) { btn.classList.remove('on'); btn.textContent = '▶ Preview'; }
      };

      const closeModal = () => { stopPreview(true); modal.remove(); };

      const renderNewScene = () => {
        const nameEl = modal.querySelector('#sc-new-name');
        const curName = nameEl ? nameEl.value : initName;
        const isDynTab = dyn.tab === 'dynamic';
        const selLights = [...selected].filter(e => e.startsWith('light.'));
        const activeList = isDynTab ? selLights : [...selected];
        const effects = [...new Set(selLights.flatMap(e => this._hass.states[e]?.attributes?.effect_list || []))].sort();
        if (dyn.effect && !effects.includes(dyn.effect)) dyn.effect = '';
        if (!dyn.effect && effects.length) dyn.effect = effects[0];

        modal.innerHTML = `
          <div class="modal-sheet theme-${this._prefs.theme}" style="max-width:440px;">
            <div class="sheet-grabber"></div>
            <div class="modal-hdr">
              <div class="modal-title">${isEdit ? (isEditDyn ? 'Edit effect' : 'Edit scene') : 'Create scene'}</div>
              <div style="display:flex;gap:6px;">
                ${editId ? `<button class="theme-pill" data-ha-sc-ed="1">⚙️ HA</button>` : ''}
                <button class="modal-close" data-close="1">✕</button>
              </div>
            </div>
            ${isEdit ? '' : `
            <div class="seg-ctrl" style="margin-bottom:10px;">
              <button type="button" class="seg-btn ${!isDynTab ? 'active' : ''}" data-sc-tab="static">Static</button>
              <button type="button" class="seg-btn ${isDynTab ? 'active' : ''}" data-sc-tab="dynamic">✨ Dynamic / Effect</button>
            </div>`}
            <div class="form-grid">
              <label class="f-lbl">Name<input class="f-in" id="sc-new-name" value="${this._esc(curName)}" placeholder="${isDynTab ? 'e.g. Fireplace' : 'e.g. Movie night'}"></label>
              ${isDynTab ? `
                <div class="rich-chips">
                  ${Object.entries(dynPresets).map(([pk, p]) => `<button type="button" class="mini-chip" data-dpreset="${pk}">${p.label}</button>`).join('')}
                </div>
                <div class="rich-chips">
                  ${dynModes.map(([mk, ml]) => `<button type="button" class="mini-chip ${dyn.kind === mk ? 'on' : ''}" data-dk="${mk}">${ml}</button>`).join('')}
                </div>
                ${dyn.kind !== 'effect' ? `
                  <div class="btn-row" style="justify-content:flex-start;">
                    <div class="hue-orb is-dyn" id="dyn-prev" style="width:34px;height:34px;${this._hueOrbStyle(dyn.colors)}"></div>
                    ${dyn.colors.map((c, i) => {
          const km = String(c).match(/^(\d{4})K$/i);
          if (km) {
            const k = Number(km[1]);
            return `<button type="button" class="swatch" data-dc-w="${i}" style="background:${this._kelvinToCss(k)};font-size:8px;font-weight:800;color:#1c1c1e;padding:0;" title="${this._t('{value} K (click to change)', { value: k })}">${Math.round(k / 100)}</button>`;
          }
          return `<input type="color" class="mini-color" data-dc="${i}" value="${c}">`;
        }).join('')}
                    ${dyn.colors.length < 6 ? `<button type="button" class="swatch add" data-dc-add="1" title="Add color">+</button>` : ''}
                    ${dyn.colors.length < 6 ? `<button type="button" class="swatch add" data-dc-white="1" title="Add white tone"><ha-icon icon="mdi:white-balance-sunny" style="--mdc-icon-size:15px;"></ha-icon></button>` : ''}
                    ${dyn.colors.length > 2 ? `<button type="button" class="swatch add" data-dc-rm="1" title="Remove last">−</button>` : ''}
                    <button type="button" class="swatch add" data-dc-img="1" title="Extract colors from image"><ha-icon icon="mdi:image-plus" style="--mdc-icon-size:15px;"></ha-icon></button>
                    <input type="file" accept="image/*" id="dyn-img-in" style="display:none;">
                  </div>
                  <div class="btn-row" style="justify-content:flex-start;gap:6px;">
                    <span class="sub-lbl" style="font-size:11px;">White tones:</span>
                    ${whiteTemps.map(k => `<button type="button" class="swatch" data-add-k="${k}" style="width:22px;height:22px;background:${this._kelvinToCss(k)};" title="${this._t('Add {value} K', { value: k })}"></button>`).join('')}
                  </div>
                  <label class="f-lbl">${dyn.kind === 'fire' ? 'Flicker speed' : 'Transition / duration'}: <b id="dyn-spd-lbl">${dyn.speed} s</b>
                    <input type="range" min="0.5" max="60" step="0.5" value="${dyn.speed}" class="apple-slider" id="dyn-spd">
                  </label>
                  <label class="f-lbl">Brightness: <b id="dyn-bri-lbl">${dyn.brightness}%</b>
                    <input type="range" min="1" max="100" value="${dyn.brightness}" class="apple-slider" id="dyn-bri">
                  </label>
                  <label class="ios-row">
                    <span>Staggered per light</span>
                    <input type="checkbox" class="ios-chk" id="dyn-stag" ${dyn.stagger ? 'checked' : ''}>
                  </label>
                  <div class="dyn-preview-bar" id="dyn-live-bar">
                    ${(selLights.length ? selLights : ['p1', 'p2', 'p3']).map((e, i) => `<div class="dyn-prev-dot" data-pdot="${i}" style="background:${this._resolveOrbColor(dyn.colors[i % dyn.colors.length])};"></div>`).join('')}
                  </div>
                ` : `
                  <label class="f-lbl">Effect
                    ${effects.length
              ? `<select class="f-in" id="dyn-eff">${effects.map(ef => `<option value="${this._esc(ef)}" ${dyn.effect === ef ? 'selected' : ''}>${this._esc(ef)}</option>`).join('')}</select>`
              : `<div class="sub-lbl">The selected lights do not report any effects.</div>`}
                  </label>
                  <label class="f-lbl">Brightness: <b id="dyn-bri-lbl">${dyn.brightness}%</b>
                    <input type="range" min="1" max="100" value="${dyn.brightness}" class="apple-slider" id="dyn-bri">
                  </label>
                `}
              ` : `
                <div class="rich-chips">
                  ${doms.map(([d, l]) => `<button type="button" class="mini-chip ${activeDoms.has(d) ? 'on' : ''}" data-sc-dom="${d}">${l}</button>`).join('')}
                </div>
                ${selLights.length ? `
                  <label class="f-lbl">Brightness (optional): <b id="sc-sbri-lbl">${dyn.staticBri > 0 ? dyn.staticBri + '%' : 'Keep current'}</b>
                    <input type="range" min="0" max="100" value="${dyn.staticBri}" class="apple-slider" id="sc-sbri">
                  </label>` : ''}
              `}
              <div data-sc-picker="1"></div>
              <div class="wiz-chips" id="sc-chips">
                ${activeList.map(eid => {
                const fn = this._hass?.states[eid]?.attributes?.friendly_name || eid;
                const cap = isDynTab && eid.startsWith('light.') ? `<span class="cap-tag">${lightCapInfo(eid).tag}</span>` : '';
                return `<span class="wiz-chip">${this._esc(fn)} ${cap}<button type="button" data-rm-sc-ent="${this._esc(eid)}">✕</button></span>`;
              }).join('')}
              </div>
              <div class="btn-row" style="margin-top:8px;">
                ${isDynTab
            ? `<button type="button" class="pill-action ${previewTimer ? 'on' : ''}" data-dyn-preview="1">${previewTimer ? '■ Stop' : '▶ Preview'}</button><button class="pill-action on" data-save-dyn="1">${this._t('Save effect ({count})', { count: selLights.length })}</button>`
            : `<button class="pill-action on" data-snap-sc="1">${this._t('Save snapshot ({count})', { count: selected.size })}</button><button class="pill-action" data-ha-sc="1">⚙️ HA Editor</button>`}
                ${isEdit ? `<button type="button" class="pill-action" style="color:#ff453a;" data-del-sc="1">${editId ? 'Delete' : 'Hide'}</button>` : ''}
              </div>
            </div>
          </div>`;

        const mountScenePicker = () => {
          const host = modal.querySelector('[data-sc-picker]');
          if (!host) return;
          this._mountEntityPicker(host, {
            value: '',
            label: isDynTab ? 'Add light' : 'Add device',
            domains: isDynTab ? ['light'] : [...activeDoms],
            onChange: eid => {
              if (!eid) return;
              if (!selected.has(eid)) {
                selected.add(eid);
                renderNewScene();
              } else {
                mountScenePicker();
              }
            }
          });
        };
        mountScenePicker();

        modal.querySelector('[data-close]')?.addEventListener('click', closeModal);
        modal.querySelector('[data-ha-sc-ed]')?.addEventListener('click', () => {
          closeModal();
          this._navigate(isEditDyn ? `/config/script/edit/${editId}` : `/config/scene/edit/${editId}`);
        });
        modal.querySelector('[data-del-sc]')?.addEventListener('click', async () => {
          const action = editId ? this._t('Delete') : this._t('Hide');
          if (!confirm(this._t('Are you sure you want to {action} "{name}"?', { name: curName, action }))) return;
          if (editId) {
            try {
              await this._hass.callApi('DELETE', isEditDyn ? `config/script/config/${editId}` : `config/scene/config/${editId}`);
              delete this._prefs.sceneColors[sceneEntityId];
              this._savePrefs();
              this._haptic('warning');
              this._toast(isEditDyn ? 'Effect deleted' : 'Scene deleted');
              closeModal();
              setTimeout(() => this._render(), 600);
            } catch (e) { this._toast(this._t('Could not delete ({value})', { value: e?.status_code || this._t('Admin access required') }), true); }
          } else {
            if (!Array.isArray(this._prefs.hiddenScenes)) this._prefs.hiddenScenes = [];
            if (!this._prefs.hiddenScenes.includes(sceneEntityId)) this._prefs.hiddenScenes.push(sceneEntityId);
            this._savePrefs();
            this._toast('Scene hidden');
            closeModal();
            this._render();
          }
        });

        modal.querySelector('[data-dyn-preview]')?.addEventListener('click', () => {
          if (previewTimer) { stopPreview(true); return; }
          const lights = [...selected].filter(e => e.startsWith('light.'));
          previewSnap = {};
          for (const eid of lights) {
            const s = this._hass?.states?.[eid];
            if (!s) continue;
            previewSnap[eid] = {
              state: s.state,
              brightness: s.attributes?.brightness,
              color_mode: s.attributes?.color_mode,
              kelvin: s.attributes?.color_temp_kelvin,
              rgb: Array.isArray(s.attributes?.rgb_color) ? [...s.attributes.rgb_color] : null
            };
          }
          const btn = modal.querySelector('[data-dyn-preview]');
          if (btn) { btn.classList.add('on'); btn.textContent = '■ Stop'; }
          previewStep = 0;
          const runTick = () => {
            const dots = modal.querySelectorAll('[data-pdot]');
            const baseB = Math.max(1, Math.min(100, Number(dyn.brightness ?? 100)));
            const count = Math.max(dots.length, lights.length);
            for (let j = 0; j < count; j++) {
              const cIdx = (dyn.stagger ? (previewStep + j) : previewStep) % dyn.colors.length;
              const rawC = dyn.colors[cIdx];
              const cssC = this._resolveOrbColor(rawC);
              const op = dyn.kind === 'fire' ? (0.45 + ((previewStep * 3 + j * 2) % 5) * 0.14) : (dyn.kind === 'pulse' ? (previewStep % 2 === 0 ? 1 : 0.3) : 1);
              if (dots[j]) {
                dots[j].style.background = cssC;
                dots[j].style.opacity = String(op);
                dots[j].style.boxShadow = `0 0 12px ${cssC}`;
              }
              const eid = lights[j];
              if (!eid) continue;
              const cap = lightCapInfo(eid);
              const km = String(rawC).match(/^(\d{4})K$/i);
              if (!cap.hasBri) {
                this._call('light', 'turn_on', { entity_id: eid });
              } else if (dyn.kind === 'effect' && dyn.effect) {
                this._call('light', 'turn_on', { entity_id: eid, effect: dyn.effect, brightness_pct: baseB });
              } else {
                const briPct = Math.max(10, Math.min(100, Math.round(baseB * op)));
                const d = { entity_id: eid, brightness_pct: briPct, transition: Math.min(1.5, Math.max(0.2, dyn.speed * 0.4)) };
                if (km && cap.hasCt) d.color_temp_kelvin = Math.max(cap.minK, Math.min(cap.maxK, Number(km[1])));
                else if (cap.hasRgb) d.rgb_color = km ? [255, 220, 175] : this._hexToRgb(rawC);
                else if (cap.hasCt) d.color_temp_kelvin = Math.round(cap.minK + (cIdx / Math.max(1, dyn.colors.length - 1)) * (cap.maxK - cap.minK));
                else d.brightness_pct = Math.max(10, Math.round(baseB * (0.3 + 0.7 * (cIdx / Math.max(1, dyn.colors.length - 1)))));
                this._call('light', 'turn_on', d);
              }
            }
            previewStep++;
          };
          runTick();
          previewTimer = setInterval(runTick, Math.max(500, Math.min(2500, dyn.speed * 600)));
        });
        modal.querySelectorAll('[data-sc-tab]').forEach(b => b.addEventListener('click', () => { dyn.tab = b.dataset.scTab; renderNewScene(); }));
        modal.querySelectorAll('[data-dpreset]').forEach(b => b.addEventListener('click', () => {
          const p = dynPresets[b.dataset.dpreset];
          if (!p) return;
          dyn.kind = p.kind;
          dyn.speed = p.speed;
          dyn.stagger = p.stagger;
          dyn.colors = [...p.colors];
          const nInp = modal.querySelector('#sc-new-name');
          if (nInp && !nInp.value.trim()) nInp.value = p.name;
          renderNewScene();
        }));
        modal.querySelectorAll('[data-dk]').forEach(b => b.addEventListener('click', () => {
          dyn.kind = b.dataset.dk;
          if (dyn.kind === 'fire' && dyn.speed > 2) dyn.speed = 0.6;
          else if (dyn.kind === 'step' && dyn.speed > 3) dyn.speed = 1;
          else if (['fade', 'aurora', 'pulse'].includes(dyn.kind) && dyn.speed < 2) dyn.speed = 5;
          renderNewScene();
        }));
        modal.querySelectorAll('[data-dc]').forEach(inp => inp.addEventListener('input', () => {
          dyn.colors[Number(inp.dataset.dc)] = inp.value;
          const p = modal.querySelector('#dyn-prev');
          if (p) p.style.cssText = `width:34px;height:34px;${this._hueOrbStyle(dyn.colors)}`;
        }));
        modal.querySelectorAll('[data-dc-w]').forEach(btn => btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.dcW);
          const curK = Number(String(dyn.colors[idx]).replace(/K$/i, '')) || 2700;
          const nextK = whiteTemps[(whiteTemps.indexOf(curK) + 1) % whiteTemps.length];
          dyn.colors[idx] = `${nextK}K`;
          renderNewScene();
        }));
        modal.querySelector('[data-dc-add]')?.addEventListener('click', () => { dyn.colors.push('#00bbf9'); renderNewScene(); });
        modal.querySelector('[data-dc-white]')?.addEventListener('click', () => { dyn.colors.push('2700K'); renderNewScene(); });
        modal.querySelectorAll('[data-add-k]').forEach(btn => btn.addEventListener('click', () => {
          const kVal = `${btn.dataset.addK}K`;
          if (dyn.colors.length < 6) dyn.colors.push(kVal);
          else dyn.colors[dyn.colors.length - 1] = kVal;
          renderNewScene();
        }));
        modal.querySelector('[data-dc-rm]')?.addEventListener('click', () => { dyn.colors.pop(); renderNewScene(); });
        modal.querySelector('#dyn-bri')?.addEventListener('input', e => {
          dyn.brightness = Number(e.target.value);
          const l = modal.querySelector('#dyn-bri-lbl');
          if (l) l.textContent = `${dyn.brightness}%`;
        });
        modal.querySelector('#sc-sbri')?.addEventListener('input', e => {
          dyn.staticBri = Number(e.target.value);
          const l = modal.querySelector('#sc-sbri-lbl');
          if (l) l.textContent = dyn.staticBri > 0 ? `${dyn.staticBri}%` : 'Keep current';
        });
        modal.querySelector('[data-dc-img]')?.addEventListener('click', () => modal.querySelector('#dyn-img-in')?.click());
        modal.querySelector('#dyn-img-in')?.addEventListener('change', async e => {
          const file = e.target.files?.[0];
          if (!file) return;
          const cols = await this._extractImageColors(file, 5);
          if (cols.length >= 2) {
            dyn.colors = cols;
            this._haptic('light');
            this._toast(this._t('Imported {value} colors from image', { value: cols.length }));
            renderNewScene();
          } else {
            this._toast('No colors detected', true);
          }
        });
        modal.querySelector('#dyn-spd')?.addEventListener('input', e => {
          dyn.speed = Number(e.target.value);
          const l = modal.querySelector('#dyn-spd-lbl');
          if (l) l.textContent = `${dyn.speed} s`;
        });
        modal.querySelector('#dyn-stag')?.addEventListener('change', e => { dyn.stagger = e.target.checked; });
        modal.querySelector('#dyn-eff')?.addEventListener('change', e => { dyn.effect = e.target.value; });
        modal.querySelectorAll('[data-sc-dom]').forEach(b => b.addEventListener('click', () => {
          const d = b.dataset.scDom;
          activeDoms.has(d) ? activeDoms.delete(d) : activeDoms.add(d);
          renderNewScene();
        }));
        modal.querySelectorAll('[data-rm-sc-ent]').forEach(b => b.addEventListener('click', () => {
          selected.delete(b.dataset.rmScEnt);
          renderNewScene();
        }));
        modal.querySelector('[data-save-dyn]')?.addEventListener('click', async () => {
          const name = modal.querySelector('#sc-new-name').value.trim();
          const lights = [...selected].filter(e => e.startsWith('light.'));
          if (!name || !lights.length) { this._toast('A name and at least one light are required', true); return; }
          if (dyn.kind === 'effect' && !dyn.effect) { this._toast('Please select an effect', true); return; }

          stopPreview(false);
          const id = (isEditDyn && editId) ? editId : `ahgc_dyn_${Date.now()}`;
          let sequence = [];
          const baseBri = Math.max(1, Math.min(100, Math.round(Number(dyn.brightness ?? 100))));
          if (dyn.kind === 'effect') {
            sequence = lights.map(eid => {
              const cap = lightCapInfo(eid);
              const d = { effect: dyn.effect };
              if (cap.hasBri) d.brightness_pct = baseBri;
              return { action: 'light.turn_on', target: { entity_id: eid }, data: d };
            });
          } else {
            const kelvinToRgb = k => {
              const m = this._kelvinToCss ? this._kelvinToCss(k).match(/\d+/g) : null;
              return m && m.length === 3 ? m.map(Number) : [255, 220, 175];
            };
            const stepsMeta = dyn.colors.map(c => {
              const km = String(c).match(/^(\d{4})K$/i);
              if (km) {
                const k = Number(km[1]);
                return { kelvin: k, rgb: kelvinToRgb(k) };
              }
              return { kelvin: null, rgb: this._hexToRgb(c) };
            });
            const rgbs = stepsMeta.map(s => s.rgb);
            const normRgbs = rgbs.map(([r, g, b]) => {
              const s = 255 / Math.max(1, r, g, b);
              return [Math.round(r * s), Math.round(g * s), Math.round(b * s)];
            });
            const segs = [];
            if (dyn.kind === 'fire') {
              for (let i = 0; i < normRgbs.length; i++) {
                for (let j = i; j < normRgbs.length; j++) segs.push([normRgbs[i], normRgbs[j]]);
              }
            } else {
              for (let i = 0; i < normRgbs.length; i++) {
                segs.push([normRgbs[i], normRgbs[(i + 1) % normRgbs.length]]);
              }
            }

            const rgbToKelvin = ([r, g, b], minK = 2200, maxK = 6500, warmBias = false) => {
              if (warmBias) {
                const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
                return Math.round(minK + lum * (maxK - minK) * 0.35);
              }
              const warmth = Math.max(-1, Math.min(1, (r - b) / 255));
              return Math.round(minK + ((1 - warmth) / 2) * (maxK - minK));
            };
            const rgbToBriPct = (_rgb, idx) => {
              const frac = stepsMeta.length > 1 ? (idx / (stepsMeta.length - 1)) : 1;
              return Math.max(10, Math.min(100, Math.round((0.3 + 0.7 * frac) * baseBri)));
            };
            const idxToKelvin = (idx, minK, maxK, warmBias = false) => {
              const frac = stepsMeta.length > 1 ? (idx / (stepsMeta.length - 1)) : 0.5;
              const hi = warmBias ? minK + (maxK - minK) * 0.4 : maxK;
              return Math.round(minK + frac * (hi - minK));
            };
            const caps = Object.fromEntries(lights.map(eid => {
              const c = lightCapInfo(eid);
              const usedKs = stepsMeta.map((s, si) => s.kelvin ?? (c.hasRgb ? rgbToKelvin(s.rgb, c.minK, c.maxK, dyn.kind === 'fire') : idxToKelvin(si, c.minK, c.maxK, dyn.kind === 'fire')));
              return [eid, {
                ...c,
                minUsedK: Math.min(...usedKs) - 300,
                maxUsedK: Math.max(...usedKs) + 300
              }];
            }));

            const ctCaps = Object.fromEntries(
              lights.filter(e => caps[e]?.hasCt).map(e => [e, [caps[e].minUsedK, caps[e].maxUsedK]])
            );
            const guardTpl = `{% set ns = namespace(ok=true) %}{% set segs = ${JSON.stringify(segs)} %}{% set ct = ${JSON.stringify(ctCaps)} %}{% for eid in ${JSON.stringify(lights)} %}{% set st = states[eid] %}{% if st is none or st.state != 'on' %}{% set ns.ok = false %}{% else %}{% set cm = st.attributes.color_mode | default('') %}{% set ef = st.attributes.effect | default('none') %}{% if ef not in [none, '', 'none', 'None'] %}{% set ns.ok = false %}{% elif cm in ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'] %}{% set rgb = st.attributes.rgb_color %}{% if rgb is iterable and rgb | length == 3 %}{% set m = namespace(d2=999999) %}{% for s in segs %}{% set a = s[0] %}{% set b = s[1] %}{% set vx = b[0] - a[0] %}{% set vy = b[1] - a[1] %}{% set vz = b[2] - a[2] %}{% set wx = rgb[0] - a[0] %}{% set wy = rgb[1] - a[1] %}{% set wz = rgb[2] - a[2] %}{% set vv = vx*vx + vy*vy + vz*vz %}{% set t = 0 if vv == 0 else [0, [1, (wx*vx + wy*vy + wz*vz) / vv] | min] | max %}{% set dx = rgb[0] - (a[0] + t*vx) %}{% set dy = rgb[1] - (a[1] + t*vy) %}{% set dz = rgb[2] - (a[2] + t*vz) %}{% set dist2 = dx*dx + dy*dy + dz*dz %}{% if dist2 < m.d2 %}{% set m.d2 = dist2 %}{% endif %}{% endfor %}{% if m.d2 > 4225 %}{% set ns.ok = false %}{% endif %}{% endif %}{% elif cm == 'color_temp' %}{% if eid not in ct %}{% set ns.ok = false %}{% else %}{% set k = st.attributes.color_temp_kelvin | int(0) %}{% if k > 0 and (k < ct[eid][0] or k > ct[eid][1]) %}{% set ns.ok = false %}{% endif %}{% endif %}{% endif %}{% endif %}{% endfor %}{{ ns.ok }}`;
            const whileCond = [{ condition: 'template', value_template: guardTpl }];
            const waitChecked = sec => {
              const ticks = Math.max(1, Math.ceil(sec));
              const stepMs = Math.max(250, Math.round((sec / ticks) * 1000));
              if (ticks === 1) return [{ delay: { milliseconds: stepMs } }];
              return [{
                repeat: {
                  while: [
                    ...whileCond,
                    { condition: 'template', value_template: `{{ repeat.index <= ${ticks} }}` }
                  ],
                  sequence: [{ delay: { milliseconds: stepMs } }]
                }
              }];
            };

            const actionFor = (eid, cIdx, tr, briOverride = null, warmBias = false, sendBri = true) => {
              const c = caps[eid] || {};
              const step = stepsMeta[cIdx % stepsMeta.length];
              const data = { transition: Number(tr.toFixed(2)) };
              if (sendBri) {
                if (briOverride != null) {
                  data.brightness_pct = Math.max(1, Math.min(100, Math.round(briOverride * (baseBri / 100))));
                } else {
                  data.brightness_pct = baseBri;
                }
              }
              if (step.kelvin != null && c.hasCt) {
                data.color_temp_kelvin = Math.max(c.minK, Math.min(c.maxK, step.kelvin));
                return { action: 'light.turn_on', target: { entity_id: eid }, data };
              }
              if (c.hasRgb) {
                data.rgb_color = step.rgb;
                return { action: 'light.turn_on', target: { entity_id: eid }, data };
              }
              if (c.hasCt) {
                data.color_temp_kelvin = step.kelvin != null ? Math.max(c.minK, Math.min(c.maxK, step.kelvin)) : idxToKelvin(cIdx % stepsMeta.length, c.minK, c.maxK, warmBias);
                return { action: 'light.turn_on', target: { entity_id: eid }, data };
              }
              if (c.hasBri) {
                if (briOverride == null) data.brightness_pct = rgbToBriPct(step.rgb, cIdx % stepsMeta.length);
                return { action: 'light.turn_on', target: { entity_id: eid }, data };
              }
              return null;
            };

            const onOffLights = lights.filter(eid => !caps[eid]?.hasBri);
            const dynLights = lights.filter(eid => caps[eid]?.hasBri);
            const stepFor = (idx, tr, briFn = null, warmBias = false, sendBri = true) => dynLights
              .map((eid, j) => {
                const cIdx = dyn.stagger ? (idx + j) % stepsMeta.length : idx;
                const bri = typeof briFn === 'function' ? briFn(j) : briFn;
                return actionFor(eid, cIdx, tr, bri, warmBias, sendBri);
              })
              .filter(Boolean);

            const initActions = [
              ...(onOffLights.length ? [{ action: 'light.turn_on', target: { entity_id: onOffLights } }] : []),
              ...stepFor(0, 0.8, dyn.kind === 'fire' ? 85 : null, dyn.kind === 'fire')
            ];

            if (dynLights.length) {
              const loopSeq = [];
              if (dyn.kind === 'fire') {
                const briKeys = [92, 46, 84, 35, 98, 54, 78, 40];
                const trFactors = [0.35, 0.55, 0.3, 0.7, 0.25, 0.5, 0.65, 0.4];
                const delayFactors = [0.65, 1.15, 0.55, 1.3, 0.6, 1.0, 1.2, 0.8];
                for (let k = 0; k < briKeys.length; k++) {
                  const tr = Math.max(0.15, dyn.speed * trFactors[k]);
                  const acts = dynLights.map((eid, j) => {
                    const off = dyn.stagger ? (k * 3 + j * 2) : k;
                    const cIdx = off % stepsMeta.length;
                    const bri = briKeys[off % briKeys.length];
                    return actionFor(eid, cIdx, tr, bri, true);
                  }).filter(Boolean);
                  loopSeq.push(...acts, ...waitChecked(dyn.speed * delayFactors[k]));
                }
              } else if (dyn.kind === 'pulse') {
                const half = Math.max(0.4, dyn.speed * 0.5);
                for (let i = 0; i < stepsMeta.length; i++) {
                  const nextIdx = (i + 1) % stepsMeta.length;
                  loopSeq.push(
                    ...stepFor(i, half, j => (dyn.stagger && j % 2 === 1 ? 95 : 22)),
                    ...waitChecked(half),
                    ...stepFor(nextIdx, half, j => (dyn.stagger && j % 2 === 1 ? 22 : 100)),
                    ...waitChecked(half)
                  );
                }
              } else if (dyn.kind === 'aurora') {
                const wave = [100, 65, 42, 78];
                for (let i = 0; i < stepsMeta.length; i++) {
                  const nextIdx = (i + 1) % stepsMeta.length;
                  loopSeq.push(
                    ...stepFor(nextIdx, dyn.speed, j => wave[(i + j) % wave.length]),
                    ...waitChecked(dyn.speed)
                  );
                }
              } else {
                const tr = dyn.kind === 'step' ? Math.min(0.2, dyn.speed * 0.25) : dyn.speed;
                for (let i = 0; i < stepsMeta.length; i++) {
                  loopSeq.push(...stepFor((i + 1) % stepsMeta.length, tr, null, false, false), ...waitChecked(dyn.speed));
                }
              }

              sequence = [
                ...initActions,
                { delay: { milliseconds: 900 } },
                {
                  repeat: {
                    while: whileCond,
                    sequence: loopSeq
                  }
                }
              ];
            } else {
              sequence = initActions;
            }
          }

          try {
            await this._hass.callApi('POST', `config/script/config/${id}`, {
              alias: name,
              description: dyn.kind === 'effect' ? `AHGC_DYN:effect:${dyn.effect}:${lights.join(',')}` : `AHGC_DYN:${dyn.kind}:${lights.join(',')}`,
              mode: 'restart',
              icon: 'mdi:palette-outline',
              sequence
            });
            if (!this._prefs.sceneColors) this._prefs.sceneColors = {};
            this._prefs.sceneColors[`script.${id}`] = dyn.kind === 'effect' ? ['#ff9f0a', '#bf5af2', '#0a84ff', '#30d158'] : [...dyn.colors];
            this._savePrefs();
            if (!isEdit && this._activeTab?.startsWith('area_')) {
              const areaId = this._activeTab.slice(5);
              setTimeout(() => {
                this._hass?.callWS({ type: 'config/entity_registry/update', entity_id: `script.${id}`, area_id: areaId }).catch(() => { });
              }, 800);
            }
            this._haptic('success');
            this._toast(this._t('Effect "{name}" saved', { name }));
            closeModal();
            setTimeout(() => this._render(), 1000);
          } catch (e) {
            this._toast(this._t('Error ({value})', { value: e?.status_code || this._t('Admin access required') }), true);
          }
        });
        modal.querySelector('[data-snap-sc]')?.addEventListener('click', async () => {
          const name = modal.querySelector('#sc-new-name').value.trim();
          const ents = [...selected];
          if (!name || !ents.length) { this._toast('A name and at least one device are required', true); return; }
          if (this._hass?.user?.is_admin && typeof this._saveGroupAsScene === 'function') {
            if (await this._saveGroupAsScene(ents, name, dyn.staticBri > 0 ? dyn.staticBri : null, !isEditDyn ? editId : null)) closeModal();
          } else {
            this._call('scene', 'create', { scene_id: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'), snapshot_entities: ents });
            this._toast(this._t('Scene "{name}" created', { name })); closeModal(); setTimeout(() => this._render(), 600);
          }
        });
        modal.querySelector('[data-ha-sc]')?.addEventListener('click', () => { closeModal(); this._navigate(editId ? `/config/scene/edit/${editId}` : '/config/scene/edit/new'); });
      };
      renderNewScene();
      modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
      this.shadowRoot.appendChild(modal);
  }
});