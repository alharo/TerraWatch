/**
 * TerraWatch OSINT Platform — Main Application Orchestrator
 */

import { ICONS } from './icons.js';
import { api } from './api.js';
import { MapController } from './mapController.js';
import { InspectorController } from './inspector.js';
import { mountCameraMonitor } from './cctvMonitor.js';
import { fetchBrowserLiveFeeds } from './liveClientFeeds.js';
import { applyDomTranslations, setLang, getLangMeta, t, fmtNum, tEventCat } from './i18n.js';

const REGIONS = {
  indonesia: { lon: 115.5, lat: -2.1, zoom: 4.3 },
  global:    { lon: 42.0,  lat: 16.0, zoom: 1.85 },
  jakarta:   { lon: 106.83, lat: -6.20, zoom: 11.2 },
  malacca:   { lon: 103.45, lat: 1.85, zoom: 7.4 },
  redsea:    { lon: 43.20, lat: 14.80, zoom: 5.8 },
  europe:    { lon: 12.50, lat: 50.20, zoom: 4.4 },
  namerica:  { lon: -94.0, lat: 37.80, zoom: 3.7 },
};

const state = {
  camFilter: 'all',
  camCategory: 'all',
  flightCategory: 'all',
  vesselMode: 'all',
  fireConf: 'all',
  fireMinFrp: 0,
  eventCategory: 'all',
  watchlistTab: 'events',
  sweepMode: false,
  bootstrap: null,
  events: [],
  vessels: [],
  fires: [],
  flights: [],
  featuredCameras: [],
  clientLiveMap: new Map(),
  clientLiveSources: [],
  wallCleanups: [],
};

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getAllLiveDirectCameras() {
  const seen = new Set();
  const out = [];
  for (const c of state.featuredCameras) {
    if (c.hasDirectFeed || c.youtubeId || c.mp4Url || c.hlsUrl || c.imageUrl || c.embedUrl) {
      if (!seen.has(c.id)) {
        seen.add(c.id);
        out.push(c);
      }
    }
  }
  for (const c of state.clientLiveMap.values()) {
    if (!seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}

let mapCtrl = null;
let inspector = null;
let viewportTimer = null;

function toast(message) {
  const host = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function injectStaticIcons() {
  document.getElementById('brand-mark-slot').innerHTML = ICONS.globeMark;
  document.getElementById('btn-toggle-rail').innerHTML = ICONS.sidebar;
  document.getElementById('search-icon-slot').innerHTML = ICONS.search;
  document.getElementById('wall-icon-slot').innerHTML = ICONS.grid;
  document.getElementById('sweep-icon-slot').innerHTML = ICONS.radar;
  document.getElementById('banner-sweep-icon').innerHTML = ICONS.radar;
  document.getElementById('btn-settings').innerHTML = ICONS.settings;
  document.getElementById('btn-close-inspector').innerHTML = ICONS.close;
  document.getElementById('btn-close-wall').innerHTML = ICONS.close;
  document.getElementById('btn-close-settings').innerHTML = ICONS.close;
}

function startClocks() {
  const localEl = document.getElementById('clock-local');
  const utcEl = document.getElementById('clock-utc');
  const tick = () => {
    const now = new Date();
    const utcStr = now.toISOString().slice(11, 19);
    const localStr = now.toTimeString().slice(0, 8);
    const offMin = -now.getTimezoneOffset();
    const offSign = offMin >= 0 ? '+' : '-';
    const offHrs = Math.floor(Math.abs(offMin) / 60);
    localEl.textContent = `${localStr} UTC${offSign}${offHrs}`;
    utcEl.textContent = `${utcStr} UTC`;
  };
  tick();
  setInterval(tick, 1000);
}

function updateSummaryCounters(boot) {
  if (!boot) return;
  const c = boot.counts;
  const totalWithClient = c.camerasTotal + state.clientLiveMap.size;
  document.getElementById('stat-cameras').textContent = fmtNum(totalWithClient);
  document.getElementById('stat-cameras-id').textContent = fmtNum(c.camerasIndonesia);
  document.getElementById('stat-maritime-alerts').textContent = fmtNum(c.vesselsSanctioned + c.vesselsDark);
  document.getElementById('stat-fires').textContent = fmtNum(c.firesTotal);

  document.getElementById('count-cameras').textContent = fmtNum(totalWithClient);
  document.getElementById('count-flights').textContent = fmtNum(c.flightsTotal);
  document.getElementById('count-vessels').textContent = fmtNum(c.vesselsTotal);
  document.getElementById('count-fires').textContent = fmtNum(c.firesTotal);
  document.getElementById('count-events').textContent = fmtNum(state.events.length || c.eventsTotal);

  const hasLiveExt =
    boot.liveStatus.usgs === 'live' ||
    boot.liveStatus.eonet === 'live' ||
    boot.liveStatus.aviation === 'opensky_live' ||
    (boot.liveStatus.cameras && boot.liveStatus.cameras.length > 0) ||
    state.clientLiveMap.size > 0;
  document.getElementById('sync-label').textContent = hasLiveExt ? t('liveApi') : t('hybridMode');
}

async function refreshViewportCameras() {
  if (!mapCtrl) return;
  try {
    const bounds = mapCtrl.getBoundsAndZoom();
    const data = await api.getCamerasViewport({
      ...bounds,
      filter: state.camFilter,
      category: state.camCategory,
    });
    // Merge browser-side live cameras (Singapore LTA, Finland Digitraffic) matching viewport
    if (state.clientLiveMap.size > 0) {
      const existingIds = new Set((data.features || []).map(f => f.properties?.id).filter(Boolean));
      const onlyID = state.camFilter === 'indonesia';
      const catFilter = state.camCategory;
      let added = 0;
      for (const c of state.clientLiveMap.values()) {
        if (existingIds.has(c.id)) continue;
        if (onlyID && c.iso !== 'ID') continue;
        if (catFilter !== 'all' && c.category !== catFilter) continue;
        if (c.lat < bounds.south || c.lat > bounds.north || c.lon < bounds.west || c.lon > bounds.east) continue;
        data.features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
          properties: {
            cluster: false,
            id: c.id,
            name: c.name,
            city: c.city,
            country: c.country,
            iso: c.iso,
            category: c.category,
            status: c.status,
            verified: true,
            liveImage: true,
          },
        });
        added++;
      }
      if (added > 0 && data.meta) {
        data.meta.visibleTotal = (data.meta.visibleTotal || 0) + added;
      }
    }
    mapCtrl.setCamerasData(data);
    const visTotal = data.meta?.visibleTotal ?? 0;
    state.lastVisibleCams = visTotal;
    document.getElementById('hud-viewport-cams').textContent = t('camsInView', { n: fmtNum(visTotal) });
  } catch (err) {
    if (err.name !== 'AbortError') console.warn('Camera viewport fetch error:', err.message);
  }
}

async function refreshFlights() {
  try {
    const data = await api.getFlights(state.flightCategory);
    state.flights = data.flights;
    mapCtrl.setFlightsData(data.flights);
    document.getElementById('count-flights').textContent = fmtNum(data.flights.length);
  } catch {}
}

async function refreshVessels() {
  try {
    const data = await api.getVessels(state.vesselMode);
    state.vessels = data.vessels;
    mapCtrl.setVesselsData(data.vessels);
    document.getElementById('count-vessels').textContent = fmtNum(data.vessels.length);
    if (state.watchlistTab === 'maritime') renderWatchlist();
  } catch {}
}

async function refreshFires() {
  try {
    const data = await api.getFires({ minFrp: state.fireMinFrp, confidence: state.fireConf });
    state.fires = data.fires;
    mapCtrl.setFiresData(data.fires);
    document.getElementById('count-fires').textContent = fmtNum(data.fires.length);
    if (state.watchlistTab === 'fires') renderWatchlist();
  } catch {}
}

async function refreshEvents() {
  try {
    const data = await api.getEvents(state.eventCategory);
    state.events = data.events;
    mapCtrl.setEventsData(data.events);
    document.getElementById('count-events').textContent = fmtNum(data.events.length);
    if (state.watchlistTab === 'events') renderWatchlist();
  } catch {}
}

async function selectEntity(type, id, flyTo = false) {
  mapCtrl.setFlightTrail(null);
  mapCtrl.setProximityCircle(null, null, 0);
  if (flyTo) {
    document.querySelectorAll('.region-pill').forEach(b => b.classList.remove('is-active'));
  }

  try {
    if (type === 'camera') {
      const cam = state.clientLiveMap.get(id) || await api.getCameraById(id);
      if (flyTo) mapCtrl.flyTo(cam.lon, cam.lat, 12.5);
      inspector.showCamera(cam);
    } else if (type === 'flight') {
      const fl = await api.getFlightById(id);
      if (flyTo) mapCtrl.flyTo(fl.lon, fl.lat, 7.2);
      if (fl.trail) mapCtrl.setFlightTrail(fl.trail);
      inspector.showFlight(fl);
    } else if (type === 'vessel') {
      const v = await api.getVesselById(id);
      if (flyTo) mapCtrl.flyTo(v.lon, v.lat, 8.2);
      inspector.showVessel(v);
    } else if (type === 'fire') {
      const fire = state.fires.find((f) => f.id === id) || await api.getFireById(id);
      if (!fire) return;
      if (flyTo) mapCtrl.flyTo(fire.lon, fire.lat, 8.5);
      inspector.showFire(fire);
    } else if (type === 'event') {
      const ev = state.events.find((e) => e.id === id) || await api.getEventById(id);
      if (!ev) return;
      if (flyTo) mapCtrl.flyTo(ev.lon, ev.lat, 7.0);
      mapCtrl.setProximityCircle(ev.lat, ev.lon, ev.radiusKm || 60);
      inspector.showEvent(ev);
    }
  } catch (err) {
    toast(t('toastLoadErr', { msg: err.message }));
  }
}

async function runProximitySweep(lat, lon, radiusKm = 100, title = null) {
  setSweepMode(false);
  mapCtrl.setProximityCircle(lat, lon, radiusKm);
  mapCtrl.flyTo(lon, lat, radiusKm <= 60 ? 9.2 : 7.8);
  try {
    const report = await api.getProximity(lat, lon, radiusKm);
    inspector.showProximityReport(report, title);
  } catch {
    toast(t('toastSweepErr'));
  }
}

function setSweepMode(active) {
  state.sweepMode = active;
  document.getElementById('btn-sweep-mode').classList.toggle('is-active', active);
  document.getElementById('sweep-banner').hidden = !active;
  mapCtrl?.setSweepCursor(active);
}

function renderWatchlist() {
  const host = document.getElementById('watchlist-body');
  const tab = state.watchlistTab;

  if (tab === 'events') {
    const list = state.events.slice(0, 14);
    host.innerHTML = list.map((ev) => {
      const tagClass = ev.severity === 'critical' ? 'tag-danger' : ev.severity === 'high' ? 'tag-fire' : ev.severity === 'elevated' ? 'tag-warn' : 'tag-info';
      return `
        <button class="watch-item" data-w-type="event" data-w-id="${ev.id}" type="button">
          <div class="watch-item-top">
            <span class="pill-tag ${tagClass}">${tEventCat(ev.category, ev.categoryLabel)}</span>
            <span class="mono-num" style="font-size:10.5px;color:var(--ink-muted)">${ev.isLiveExternal ? 'LIVE' : 'OSINT'}</span>
          </div>
          <span class="watch-item-title">${ev.title}</span>
          <div class="watch-item-meta">
            <span>${ev.region}</span>
          </div>
        </button>
      `;
    }).join('');
  } else if (tab === 'maritime') {
    const list = (state.bootstrap?.maritimeWatchlist || state.vessels.filter(v => v.sanctioned || v.aisDark || v.aisSpoofing)).slice(0, 15);
    host.innerHTML = list.map((v) => `
      <button class="watch-item" data-w-type="vessel" data-w-id="${v.id}" type="button">
        <div class="watch-item-top">
          <span class="pill-tag ${v.sanctioned ? 'tag-danger' : v.aisDark ? 'tag-warn' : 'tag-spoof'}">
            ${v.sanctioned && v.aisDark ? t('tagSancAisOff') : v.sanctioned ? t('tagSancLabel') : v.aisDark ? t('tagAisOff', { h: v.darkHours }) : t('ttFlagSpoof')}
          </span>
          <span class="mono-num" style="font-size:10.5px;color:var(--c-vessel-sanctioned)">${t('tagRisk', { n: v.riskScore })}</span>
        </div>
        <span class="watch-item-title">${v.name}</span>
        <div class="watch-item-meta">
          <span>${v.region}</span>
          <span class="mono-num">${v.flag.split(' ')[0]}</span>
        </div>
      </button>
    `).join('');
  } else if (tab === 'cameras') {
    const liveDirect = getAllLiveDirectCameras();
    const ytCams = liveDirect.filter(c => c.youtubeId);
    const openDataCams = liveDirect.filter(c => !c.youtubeId && (c.sourceGroup === 'opendata_na' || c.sourceGroup === 'opendata_intl'));
    const otherDirect = liveDirect.filter(c => !c.youtubeId && c.sourceGroup !== 'opendata_na' && c.sourceGroup !== 'opendata_intl');
    const idPortals = state.featuredCameras.filter(c => c.iso === 'ID' && !(c.hasDirectFeed || c.youtubeId || c.mp4Url || c.hlsUrl || c.imageUrl));
    const combined = [...ytCams.slice(0, 6), ...openDataCams.slice(0, 6), ...otherDirect.slice(0, 4), ...idPortals.slice(0, 4)];
    host.innerHTML = combined.map((c) => {
      const isDirect = Boolean(c.hasDirectFeed || c.youtubeId || c.mp4Url || c.hlsUrl || c.imageUrl || c.embedUrl);
      const badge = c.youtubeId ? t('tagLive247') : c.mp4Url ? t('tagLiveMp4') : c.hlsUrl ? t('tagLiveVideo') : c.imageUrl ? t('tagLivePhoto') : t('tagSatPortal');
      const badgeColor = isDirect ? 'var(--c-ok)' : 'var(--ink-muted)';
      return `
        <button class="watch-item" data-w-type="camera" data-w-id="${c.id}" type="button">
          <div class="watch-item-top">
            <span class="pill-tag ${isDirect ? 'tag-vessel' : 'tag-camera'}">${c.country === 'Indonesia' ? c.region : c.country}</span>
            <span class="mono-num" style="font-size:10px;color:${badgeColor};font-weight:600">${badge}</span>
          </div>
          <span class="watch-item-title">${c.name}</span>
          <div class="watch-item-meta">
            <span>${c.source}</span>
          </div>
        </button>
      `;
    }).join('');
  } else if (tab === 'fires') {
    const topFires = [...state.fires].sort((a, b) => b.frp - a.frp).slice(0, 14);
    host.innerHTML = topFires.map((f) => `
      <button class="watch-item" data-w-type="fire" data-w-id="${f.id}" type="button">
        <div class="watch-item-top">
          <span class="pill-tag tag-fire">${f.satellite.split(' ')[0]} VIIRS</span>
          <span class="mono-num accent-fire" style="font-size:11px;font-weight:700">${f.frp} MW</span>
        </div>
        <span class="watch-item-title">${f.region}</span>
        <div class="watch-item-meta">
          <span>${f.country}</span>
          <span class="mono-num">${f.confidencePct}% conf</span>
        </div>
      </button>
    `).join('');
  }

  host.querySelectorAll('[data-w-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectEntity(btn.dataset.wType, btn.dataset.wId, true);
    });
  });
}

// === MULTI-CCTV MONITORING WALL ===
function clearWallMonitors() {
  for (const fn of state.wallCleanups) {
    try { fn(); } catch {}
  }
  state.wallCleanups = [];
}

function renderCctvWall(region = 'broadcast') {
  clearWallMonitors();
  const grid = document.getElementById('cctv-wall-grid');
  grid.innerHTML = '';

  const allLive = getAllLiveDirectCameras();
  let list = [];
  if (region === 'broadcast') {
    // Priority #3: 24/7 Verified YouTube / EarthCam / Volcano / Airport / NASA ISS live broadcasts
    const yt = allLive.filter(c => c.youtubeId);
    const idYt = yt.filter(c => c.iso === 'ID');
    const globalYt = yt.filter(c => c.iso !== 'ID');
    list = [...idYt.slice(0, 3), ...globalYt.slice(0, 6)];
    if (list.length < 9) {
      const ids = new Set(list.map(c => c.id));
      for (const c of allLive) {
        if (!ids.has(c.id)) {
          list.push(c);
          if (list.length >= 9) break;
        }
      }
    }
  } else if (region === 'opendata') {
    // Priority #4: Diverse mix of Open Data city catalogs (London TfL MP4, HK TD, Austin, Calgary, Toronto, Ottawa, Oregon, Iowa)
    const od = allLive.filter(c => c.sourceGroup === 'opendata_na' || c.sourceGroup === 'opendata_intl');
    const bySrc = new Map();
    for (const c of od) {
      const k = c.source || 'od';
      if (!bySrc.has(k)) bySrc.set(k, []);
      bySrc.get(k).push(c);
    }
    const queues = Array.from(bySrc.values());
    let round = 0;
    while (list.length < 9 && queues.length > 0) {
      let added = 0;
      for (const q of queues) {
        if (round < q.length) {
          list.push(q[round]);
          added++;
          if (list.length >= 9) break;
        }
      }
      if (!added) break;
      round++;
    }
    if (list.length < 9) {
      const ids = new Set(list.map(c => c.id));
      for (const c of allLive.filter(x => x.imageUrl || x.mp4Url)) {
        if (!ids.has(c.id)) {
          list.push(c);
          if (list.length >= 9) break;
        }
      }
    }
  } else if (region === 'live') {
    // Curated mix across HLS, MP4, snapshots & Indonesia live feeds
    const mp4 = allLive.filter(c => c.mp4Url).slice(0, 2);
    const idHls = allLive.filter(c => c.iso === 'ID' && c.hlsUrl).slice(0, 2);
    const yt = allLive.filter(c => c.youtubeId).slice(0, 2);
    const snaps = allLive.filter(c => !c.youtubeId && !c.mp4Url && c.imageUrl).slice(0, 5);
    const ids = new Set();
    for (const c of [...yt, ...mp4, ...idHls, ...snaps]) {
      if (!ids.has(c.id)) {
        ids.add(c.id);
        list.push(c);
        if (list.length >= 9) break;
      }
    }
  } else if (region === 'indonesia') {
    const idYt = allLive.filter(c => c.iso === 'ID' && c.youtubeId);
    const idHls = allLive.filter(c => c.iso === 'ID' && !c.youtubeId && (c.hlsUrl || c.imageUrl));
    const idOther = state.featuredCameras.filter(c => c.iso === 'ID' && !(c.youtubeId || c.hlsUrl || c.imageUrl));
    list = [...idYt, ...idHls, ...idOther].slice(0, 9);
  } else {
    const globalLive = allLive.filter(c => c.iso !== 'ID');
    const globalOther = state.featuredCameras.filter(c => c.iso !== 'ID' && !(c.youtubeId || c.mp4Url || c.hlsUrl || c.imageUrl));
    list = [...globalLive, ...globalOther].slice(0, 9);
  }

  for (const cam of list) {
    const tile = document.createElement('div');
    tile.className = 'wall-tile';
    const stage = document.createElement('div');
    const meta = document.createElement('div');
    meta.className = 'wall-tile-meta';
    meta.innerHTML = `
      <div style="min-width:0;">
        <div class="wall-tile-name">${cam.name}</div>
        <div class="wall-tile-sub">${cam.city} · ${cam.source}</div>
      </div>
      <button class="ghost-btn-sm" type="button">${t('focus')}</button>
    `;
    meta.querySelector('button').addEventListener('click', () => {
      closeWallDialog();
      selectEntity('camera', cam.id, true);
    });
    tile.appendChild(stage);
    tile.appendChild(meta);
    grid.appendChild(tile);

    const cleanup = mountCameraMonitor(stage, cam, { compact: true });
    state.wallCleanups.push(cleanup);
  }
}

function closeWallDialog() {
  clearWallMonitors();
  document.getElementById('cctv-wall-dialog').close();
}

// === SETTINGS & LIVE SOURCES DIALOG ===
function renderSourcesStatus() {
  const host = document.getElementById('sources-status-list');
  const s = state.bootstrap?.liveStatus || {};
  const health = Array.isArray(s.cameraHealth) ? s.cameraHealth : [];
  const mergedCamSources = [...(s.cameras || []), ...state.clientLiveSources.filter(x => x.includes('LTA') || x.includes('Digitraffic'))];
  const rows = [
    { name: t('srcCamIndex'), status: t('srcNodes', { n: fmtNum((state.bootstrap?.counts.camerasTotal || 215464) + state.clientLiveMap.size) }), ok: true },
    { name: t('srcCamLive'), status: `${mergedCamSources.length} active feeds`, ok: true },
    { name: t('srcOpenSky'), status: s.aviation === 'opensky_live' ? t('srcLiveConnected') : t('srcKinematicHybrid'), ok: s.aviation === 'opensky_live' },
    { name: t('srcMaritime'), status: s.maritime === 'digitraffic_live_hybrid' ? t('srcBalticHybrid') : t('srcGlobalHybrid'), ok: true },
    { name: t('srcUsgs'), status: s.usgs === 'live' ? t('srcLiveConnected') : t('srcOfflineFallback'), ok: s.usgs === 'live' },
    { name: t('srcEonet'), status: s.eonet === 'live' ? t('srcLiveConnected') : t('srcOfflineFallback'), ok: s.eonet === 'live' },
    { name: t('srcFirms'), status: s.firms === 'nasa_firms_live' ? t('srcFirmsLiveKey') : s.firms === 'eonet_live_hybrid' ? t('srcEonetHybrid') : t('srcViirsModel'), ok: s.firms === 'nasa_firms_live' },
  ];

  const healthHtml = health.length > 0 ? `
    <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border-subtle);font-size:11px;font-weight:600;color:var(--ink-secondary);text-transform:uppercase;letter-spacing:0.04em;">
      ${t('srcOpenDataCatalogs')} (${health.length})
    </div>
    ${health.map(h => {
      const ok = h.status === 'live';
      const badgeCls = ok ? 'tag-vessel' : h.status === 'key_required' ? 'tag-info' : 'tag-warn';
      const text = ok ? `${h.count} · ${h.latencyMs}ms` : h.status === 'key_required' ? 'API Key' : h.status.toUpperCase();
      return `
        <div class="source-row">
          <span style="font-size:12px;">${h.label}</span>
          <span class="pill-tag ${badgeCls}">${text}</span>
        </div>
      `;
    }).join('')}
  ` : '';

  host.innerHTML = rows.map(r => `
    <div class="source-row">
      <span>${r.name}</span>
      <span class="pill-tag ${r.ok ? 'tag-vessel' : 'tag-info'}">${r.status}</span>
    </div>
  `).join('') + healthHtml;
}

// === OMNIBOX SEARCH ===
function bindOmnibox() {
  const input = document.getElementById('omnibox-input');
  const dropdown = document.getElementById('omnibox-results');
  let timer = null;

  const closeDropdown = () => { dropdown.hidden = true; };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) {
      closeDropdown();
      return;
    }
    timer = setTimeout(async () => {
      try {
        const { results } = await api.search(q);
        if (!results.length) {
          dropdown.innerHTML = `<div style="padding:10px;font-size:12px;color:var(--ink-secondary)">${t('searchEmpty', { q })}</div>`;
          dropdown.hidden = false;
          return;
        }
        dropdown.innerHTML = results.map((r) => {
          const typeBadge =
            r.type === 'camera' ? `<span class="pill-tag tag-camera">${t('tagCctv')}</span>` :
            r.type === 'flight' ? `<span class="pill-tag tag-flight">${t('tagFlight')}</span>` :
            r.type === 'vessel' ? `<span class="pill-tag ${r.sanctioned ? 'tag-danger' : r.aisDark ? 'tag-warn' : 'tag-vessel'}">${r.sanctioned ? t('ttFlagSanctioned') : r.aisDark ? t('ttFlagDark') : t('tagVessel')}</span>` :
            r.type === 'fire' ? `<span class="pill-tag tag-fire">${t('tagFire')}</span>` :
            `<span class="pill-tag tag-info">${t('tagEvent')}</span>`;
          const title = r.name || r.callsign || r.title || r.region;
          const sub = r.type === 'camera' ? `${r.city}, ${r.country} · ${r.source}`
            : r.type === 'flight' ? `${r.airline} · ${r.route || r.country}`
            : r.type === 'vessel' ? `${r.vesselType} · ${r.region}`
            : r.type === 'fire' ? `${r.frp} MW · ${r.satellite}`
            : `${r.region} · ${r.source}`;
          return `
            <button class="search-item" data-s-type="${r.type}" data-s-id="${r.id}" type="button">
              <div class="search-item-main">
                <span class="search-item-title">${title}</span>
                <span class="search-item-sub">${sub}</span>
              </div>
              ${typeBadge}
            </button>
          `;
        }).join('');
        dropdown.hidden = false;

        dropdown.querySelectorAll('[data-s-type]').forEach((btn) => {
          btn.addEventListener('click', () => {
            closeDropdown();
            input.blur();
            selectEntity(btn.dataset.sType, btn.dataset.sId, true);
          });
        });
      } catch {}
    }, 160);
  });

  document.addEventListener('click', (e) => {
    if (!document.getElementById('omnibox').contains(e.target)) closeDropdown();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.key === '/' && document.activeElement !== input && document.activeElement.tagName !== 'INPUT') ||
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      input.focus();
      input.select();
    } else if (e.key === 'Escape') {
      closeDropdown();
      if (state.sweepMode) setSweepMode(false);
      else if (!document.getElementById('right-inspector').hidden) inspector.close();
    }
  });
}

function bindUIControls() {
  // Rail collapse toggle
  const rail = document.getElementById('left-rail');
  const railBtn = document.getElementById('btn-toggle-rail');
  railBtn.addEventListener('click', () => {
    const collapsed = rail.classList.toggle('is-collapsed');
    railBtn.setAttribute('aria-expanded', String(!collapsed));
  });

  // Brand Home click -> Indonesia focus
  document.getElementById('brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    const r = REGIONS.indonesia;
    mapCtrl.flyTo(r.lon, r.lat, r.zoom);
  });

  // Region quick pills
  document.querySelectorAll('.region-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.region-pill').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      const r = REGIONS[btn.dataset.region];
      if (r) mapCtrl.flyTo(r.lon, r.lat, r.zoom);
    });
  });

  // Layer checkboxes
  for (const name of ['cameras', 'flights', 'vessels', 'fires', 'events']) {
    const cb = document.getElementById(`toggle-${name}`);
    const block = cb.closest('.layer-block');
    cb.addEventListener('change', () => {
      mapCtrl.setLayerVisibility(name, cb.checked);
      block.classList.toggle('is-off', !cb.checked);
    });
  }

  // Camera filters
  document.querySelectorAll('[data-cam-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-cam-filter]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.camFilter = btn.dataset.camFilter;
      refreshViewportCameras();
    });
  });
  document.getElementById('select-cam-cat').addEventListener('change', (e) => {
    state.camCategory = e.target.value;
    refreshViewportCameras();
  });
  const heatBtn = document.getElementById('btn-cam-heatmap');
  heatBtn.addEventListener('click', () => {
    const active = heatBtn.classList.toggle('is-active');
    mapCtrl.setCamHeatmap(active);
  });

  // Flight filter
  document.querySelectorAll('[data-flight-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-flight-cat]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.flightCategory = btn.dataset.flightCat;
      refreshFlights();
    });
  });

  // Vessel mode filter (All / Sanctioned / AIS Dark / Alerts)
  document.querySelectorAll('[data-vessel-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-vessel-mode]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.vesselMode = btn.dataset.vesselMode;
      refreshVessels();
    });
  });

  // Fire filters
  document.querySelectorAll('[data-fire-conf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-fire-conf]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.fireConf = btn.dataset.fireConf;
      refreshFires();
    });
  });
  const frpRange = document.getElementById('range-min-frp');
  const frpVal = document.getElementById('val-min-frp');
  frpRange.addEventListener('input', () => {
    state.fireMinFrp = Number(frpRange.value);
    frpVal.textContent = `${state.fireMinFrp} MW`;
    refreshFires();
  });

  // Event category filter
  document.getElementById('select-event-cat').addEventListener('change', (e) => {
    state.eventCategory = e.target.value;
    refreshEvents();
  });

  // Reset all layers & filters
  document.getElementById('btn-reset-layers').addEventListener('click', () => {
    for (const name of ['cameras', 'flights', 'vessels', 'fires', 'events']) {
      const cb = document.getElementById(`toggle-${name}`);
      cb.checked = true;
      cb.closest('.layer-block').classList.remove('is-off');
      mapCtrl.setLayerVisibility(name, true);
    }
    state.camFilter = 'all';
    state.camCategory = 'all';
    state.flightCategory = 'all';
    state.vesselMode = 'all';
    state.fireConf = 'all';
    state.fireMinFrp = 0;
    state.eventCategory = 'all';
    document.getElementById('select-cam-cat').value = 'all';
    document.getElementById('select-event-cat').value = 'all';
    frpRange.value = '0';
    frpVal.textContent = '0 MW';
    heatBtn.classList.remove('is-active');
    mapCtrl.setCamHeatmap(false);
    document.querySelectorAll('.layer-subcontrols .seg-group').forEach(g => {
      const btns = g.querySelectorAll('.seg-btn');
      btns.forEach((b, i) => b.classList.toggle('is-active', i === 0));
    });
    refreshViewportCameras();
    refreshFlights();
    refreshVessels();
    refreshFires();
    refreshEvents();
    toast(t('toastReset'));
  });

  // Language switcher (en, zh, hi, es, ar RTL, id)
  const langSelect = document.getElementById('select-lang');
  if (langSelect) {
    langSelect.addEventListener('change', (e) => {
      const code = e.target.value;
      if (!setLang(code)) return;
      updateSummaryCounters(state.bootstrap);
      if (state.lastVisibleCams != null) {
        document.getElementById('hud-viewport-cams').textContent = t('camsInView', { n: fmtNum(state.lastVisibleCams) });
      }
      const projBtnEl = document.getElementById('btn-projection');
      if (projBtnEl && mapCtrl) {
        projBtnEl.textContent = mapCtrl.isGlobe ? t('hudMercator') : t('hudGlobe');
      }
      renderWatchlist();
      inspector.rerender();
      const wallDlg = document.getElementById('cctv-wall-dialog');
      if (wallDlg.open) {
        const activeWallBtn = wallDlg.querySelector('[data-wall-region].is-active');
        renderCctvWall(activeWallBtn?.dataset.wallRegion || 'broadcast');
      }
      const settingsDlg = document.getElementById('settings-dialog');
      if (settingsDlg.open) renderSourcesStatus();
      if (mapCtrl?.map) mapCtrl.map.resize();
      toast(t('toastLangSwitched', { name: getLangMeta(code).name }));
    });
  }

  // Watchlist Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('is-active');
        b.setAttribute('aria-selected', 'false');
      });
      btn.classList.add('is-active');
      btn.setAttribute('aria-selected', 'true');
      state.watchlistTab = btn.dataset.tab;
      renderWatchlist();
    });
  });

  // Sweep Mode
  document.getElementById('btn-sweep-mode').addEventListener('click', () => setSweepMode(!state.sweepMode));
  document.getElementById('btn-cancel-sweep').addEventListener('click', () => setSweepMode(false));

  // Basemap switcher
  document.querySelectorAll('[data-basemap]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-basemap]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      mapCtrl.setBasemap(btn.dataset.basemap);
    });
  });

  // 3D Globe / Mercator switcher
  const projBtn = document.getElementById('btn-projection');
  projBtn.addEventListener('click', () => {
    const globe = mapCtrl.toggleProjection();
    projBtn.classList.toggle('is-active', globe);
    projBtn.textContent = globe ? t('hudMercator') : t('hudGlobe');
  });

  // Zoom controls
  document.getElementById('btn-zoom-in').addEventListener('click', () => mapCtrl.map.zoomIn());
  document.getElementById('btn-zoom-out').addEventListener('click', () => mapCtrl.map.zoomOut());
  document.getElementById('btn-reset-bearing').addEventListener('click', () => mapCtrl.map.resetNorthPitch());

  // CCTV Wall Dialog
  const wallDialog = document.getElementById('cctv-wall-dialog');
  document.getElementById('btn-cctv-wall').addEventListener('click', () => {
    wallDialog.showModal();
    wallDialog.querySelectorAll('[data-wall-region]').forEach(b => {
      b.classList.toggle('is-active', b.dataset.wallRegion === 'broadcast');
    });
    renderCctvWall('broadcast');
  });
  document.getElementById('btn-close-wall').addEventListener('click', closeWallDialog);
  wallDialog.addEventListener('cancel', () => clearWallMonitors());
  wallDialog.querySelectorAll('[data-wall-region]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wallDialog.querySelectorAll('[data-wall-region]').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      renderCctvWall(btn.dataset.wallRegion);
    });
  });

  // Settings & Manual Sync
  const settingsDialog = document.getElementById('settings-dialog');
  document.getElementById('btn-settings').addEventListener('click', () => {
    renderSourcesStatus();
    settingsDialog.showModal();
  });
  document.getElementById('btn-close-settings').addEventListener('click', () => settingsDialog.close());

  const triggerSync = async (creds = {}) => {
    const dot = document.getElementById('sync-dot');
    dot.classList.add('is-syncing');
    try {
      await api.syncLive(creds);
      const boot = await api.getBootstrap();
      state.bootstrap = boot;
      state.featuredCameras = boot.featuredCameras;
      updateSummaryCounters(boot);
      await Promise.all([refreshViewportCameras(), refreshFlights(), refreshVessels(), refreshFires(), refreshEvents()]);
      renderSourcesStatus();
      toast(t('toastSyncOk'));
    } catch {
      toast(t('toastSyncFallback'));
    } finally {
      dot.classList.remove('is-syncing');
    }
  };

  const hydrateClientLive = async () => {
    const res = await fetchBrowserLiveFeeds({
      needUsgs: state.bootstrap?.liveStatus?.usgs !== 'live',
      needEonet: state.bootstrap?.liveStatus?.eonet !== 'live',
    });
    if (res.cameras.length > 0) {
      for (const c of res.cameras) state.clientLiveMap.set(c.id, c);
      state.clientLiveSources = res.activeSources;
      updateSummaryCounters(state.bootstrap);
      const totalWithClient = (state.bootstrap?.counts?.camerasTotal || 215464) + state.clientLiveMap.size;
      document.getElementById('stat-cameras').textContent = fmtNum(totalWithClient);
      document.getElementById('count-cameras').textContent = fmtNum(totalWithClient);
      refreshViewportCameras();
      if (state.watchlistTab === 'cameras') renderWatchlist();
    }
    if (res.usgsEvents.length > 0 || res.eonetEvents.length > 0) {
      const existingIds = new Set(state.events.map(e => e.id));
      const additions = [...res.usgsEvents, ...res.eonetEvents].filter(e => !existingIds.has(e.id));
      if (additions.length > 0) {
        state.events = [...additions, ...state.events];
        mapCtrl?.setEventsData(state.events);
        document.getElementById('count-events').textContent = fmtNum(state.events.length);
        if (state.watchlistTab === 'events') renderWatchlist();
      }
    }
  };

  document.getElementById('btn-sync-now').addEventListener('click', async () => {
    await triggerSync();
    await hydrateClientLive();
  });

  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn-save-sync');
    btn.disabled = true;
    await triggerSync({
      firmsKey: document.getElementById('input-firms-key').value,
      openskyUser: document.getElementById('input-opensky-user').value,
      openskyPass: document.getElementById('input-opensky-pass').value,
      windyKey: document.getElementById('input-windy-key')?.value || '',
    });
    btn.disabled = false;
    settingsDialog.close();
  });
}

async function boot() {
  injectStaticIcons();
  applyDomTranslations();
  startClocks();

  inspector = new InspectorController({
    onClose: () => {
      mapCtrl?.setFlightTrail(null);
      mapCtrl?.setProximityCircle(null, null, 0);
    },
    onSweep: (lat, lon, r, title) => runProximitySweep(lat, lon, r, title),
    onPickResult: (type, id) => selectEntity(type, id, true),
    onOpenNearestLive: (lat, lon) => {
      const liveList = getAllLiveDirectCameras();
      if (!liveList.length) {
        toast(t('toastNoLiveCam'));
        return;
      }
      // Prefer real snapshot/HLS cameras closest to the selected coordinate
      let best = null;
      let bestDist = Infinity;
      for (const c of liveList) {
        const d = haversineKm(lat, lon, c.lat, c.lon);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      if (best) {
        toast(t('toastNearestLive', { name: best.name, km: Math.round(bestDist) }));
        selectEntity('camera', best.id, true);
      }
    },
  });

  bindOmnibox();
  bindUIControls();

  const bootstrap = await api.getBootstrap();
  const basemapData = await api.getBasemap();
  state.bootstrap = bootstrap;
  state.featuredCameras = bootstrap.featuredCameras;
  updateSummaryCounters(bootstrap);

  const updateHudCoords = (lat, lon, zoom) => {
    const ns = lat < 0 ? 'S' : 'N';
    const ew = lon < 0 ? 'W' : 'E';
    document.getElementById('hud-coords').textContent = `${Math.abs(lat).toFixed(4)}° ${ns}, ${Math.abs(lon).toFixed(4)}° ${ew}`;
    document.getElementById('hud-zoom').textContent = `Z ${zoom.toFixed(1)}`;
  };

  mapCtrl = new MapController('map', {
    isSweepMode: () => state.sweepMode,
    onSweepPoint: (lat, lon) => runProximitySweep(lat, lon, 100),
    onSelectEntity: (type, id) => selectEntity(type, id, false),
    onMouseMove: updateHudCoords,
    onCameraMove: updateHudCoords,
    onViewportChange: () => {
      clearTimeout(viewportTimer);
      viewportTimer = setTimeout(refreshViewportCameras, 130);
    },
  });

  await mapCtrl.init(basemapData);

  await Promise.all([
    refreshViewportCameras(),
    refreshFlights(),
    refreshVessels(),
    refreshFires(),
    refreshEvents(),
  ]);

  renderWatchlist();

  // In Cloudflare Pages edge mode, hydrate live feeds from /api/edge/feed in background
  if (bootstrap.mode === 'cloudflare_edge') {
    const runEdgeSync = async () => {
      try {
        await api.syncLive();
        const updatedBoot = await api.getBootstrap();
        state.bootstrap = updatedBoot;
        state.featuredCameras = updatedBoot.featuredCameras;
        updateSummaryCounters(updatedBoot);
        await Promise.all([refreshViewportCameras(), refreshFlights(), refreshVessels(), refreshFires(), refreshEvents()]);
        renderWatchlist();
      } catch {}
    };
    runEdgeSync();
    setInterval(() => {
      if (document.visibilityState === 'visible') {
        runEdgeSync();
      }
    }, 180000);
  }

  // Non-blocking browser-side direct hydration of Singapore LTA, Finland Digitraffic, USGS & EONET
  fetchBrowserLiveFeeds({
    needUsgs: bootstrap.liveStatus.usgs !== 'live',
    needEonet: bootstrap.liveStatus.eonet !== 'live',
  }).then((res) => {
    if (res.cameras.length > 0) {
      for (const c of res.cameras) state.clientLiveMap.set(c.id, c);
      state.clientLiveSources = res.activeSources;
      updateSummaryCounters(state.bootstrap);
      const totalWithClient = (state.bootstrap?.counts?.camerasTotal || 215464) + state.clientLiveMap.size;
      document.getElementById('stat-cameras').textContent = fmtNum(totalWithClient);
      document.getElementById('count-cameras').textContent = fmtNum(totalWithClient);
      refreshViewportCameras();
      if (state.watchlistTab === 'cameras') renderWatchlist();
    }
    if (res.usgsEvents.length > 0 || res.eonetEvents.length > 0) {
      const existingIds = new Set(state.events.map(e => e.id));
      const additions = [...res.usgsEvents, ...res.eonetEvents].filter(e => !existingIds.has(e.id));
      if (additions.length > 0) {
        state.events = [...additions, ...state.events];
        mapCtrl?.setEventsData(state.events);
        document.getElementById('count-events').textContent = fmtNum(state.events.length);
        if (state.watchlistTab === 'events') renderWatchlist();
      }
    }
  }).catch(() => {});

  // Smooth live kinematic polling every 4 seconds for real-time aircraft & ship motion
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      refreshFlights();
      refreshVessels();
    }
  }, 4000);
}

boot().catch((err) => {
  console.error('[TerraWatch] Boot error:', err);
  toast(t('toastBootErr'));
});
