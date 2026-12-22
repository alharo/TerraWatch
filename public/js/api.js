/**
 * TerraWatch Client API Layer
 * ---------------------------
 * Supports two runtime modes seamlessly:
 * 1. Local Node.js server mode (`npm start`) — queries /api/* directly.
 * 2. Cloudflare Pages edge mode (`terrawatch-b8p.pages.dev`) — detected when
 *    /api/bootstrap returns `{ mode: 'cloudflare_edge' }`. Loads the shared
 *    isomorphic engines from /js/engines/*.mjs in browser memory (<5 ms queries,
 *    0 Worker CPU) and hydrates them from /api/edge/feed?source=... relays.
 */

let camAbortController = null;
let searchAbortController = null;

const edgeState = {
  enabled: false,
  readyPromise: null,
  engines: null,
  lastGlobalSync: null,
  hasFirmsKey: false,
  hasOpenSkyAuth: false,
  hasWindyKey: false,
};

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function ensureEdgeEngines() {
  if (edgeState.engines) return edgeState.engines;
  if (!edgeState.readyPromise) {
    edgeState.readyPromise = Promise.all([
      import('./engines/worldBasemap.mjs'),
      import('./engines/cameraIndex.mjs'),
      import('./engines/aviationEngine.mjs'),
      import('./engines/maritimeEngine.mjs'),
      import('./engines/fireEventsEngine.mjs'),
    ]).then(([basemap, camMod, aviMod, marMod, fireMod]) => {
      edgeState.engines = {
        WORLD_LANDMASS: basemap.WORLD_LANDMASS,
        WORLD_GRATICULE: basemap.WORLD_GRATICULE,
        cameraIndex: camMod.cameraIndex,
        aviationEngine: aviMod.aviationEngine,
        maritimeEngine: marMod.maritimeEngine,
        fireEventsEngine: fireMod.fireEventsEngine,
      };
      return edgeState.engines;
    });
  }
  return edgeState.readyPromise;
}

function buildEdgeBootstrap(engines) {
  const { cameraIndex, aviationEngine, maritimeEngine, fireEventsEngine } = engines;
  const flights = aviationEngine.getAll();
  const vessels = maritimeEngine.getAll();
  const fires = fireEventsEngine.getFires();
  const events = fireEventsEngine.getEvents();
  return {
    mode: 'cloudflare_edge',
    platform: 'TerraWatch OSINT',
    serverTime: new Date().toISOString(),
    lastGlobalSync: edgeState.lastGlobalSync,
    hasFirmsKey: edgeState.hasFirmsKey,
    hasOpenSkyAuth: edgeState.hasOpenSkyAuth,
    hasWindyKey: edgeState.hasWindyKey,
    counts: {
      camerasTotal: cameraIndex.stats.total,
      camerasIndonesia: cameraIndex.stats.indonesia,
      camerasLiveFeeds: cameraIndex.stats.liveFeeds,
      flightsTotal: flights.stats.total,
      flightsMilitary: flights.stats.military,
      flightsEmergency: flights.stats.emergency,
      vesselsTotal: vessels.stats.total,
      vesselsSanctioned: vessels.stats.sanctioned,
      vesselsDark: vessels.stats.aisDark,
      vesselsSpoofing: vessels.stats.aisSpoofing,
      firesTotal: fires.stats.total,
      firesIndonesia: fires.stats.indonesia,
      firesHigh: fires.stats.highConfidence,
      eventsTotal: events.stats.total,
      eventsCritical: events.stats.critical,
    },
    liveStatus: {
      cameras: cameraIndex.stats.liveSources,
      cameraHealth: cameraIndex.stats.sourceHealth,
      aviation: flights.stats.liveStatus,
      maritime: vessels.stats.liveStatus,
      usgs: events.stats.sourceStatus.usgs,
      eonet: events.stats.sourceStatus.eonet,
      firms: fires.stats.liveStatus,
    },
    featuredCameras: cameraIndex.getFeaturedList('all').slice(0, 120),
    maritimeWatchlist: maritimeEngine.getWatchlist(18),
  };
}

async function fetchEdgeFeed(source, body = null) {
  if (body) {
    return fetchJson(`/api/edge/feed?source=${source}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  return fetchJson(`/api/edge/feed?source=${source}`);
}

async function syncEdgeFeeds(config = {}) {
  const engines = await ensureEdgeEngines();
  const hasAviCreds = Boolean(config.openskyUser && config.openskyPass);
  const hasFirmsKey = Boolean(config.firmsKey && config.firmsKey.trim().length >= 16);
  const hasWindyKey = Boolean(config.windyKey && config.windyKey.trim().length >= 16);
  if (hasFirmsKey) edgeState.hasFirmsKey = true;
  if (hasAviCreds) edgeState.hasOpenSkyAuth = true;
  if (hasWindyKey) edgeState.hasWindyKey = true;

  const tasks = [
    fetchEdgeFeed('cameras'),
    fetchEdgeFeed('cameras_opendata_na'),
    fetchEdgeFeed('cameras_opendata_intl'),
    fetchEdgeFeed('aviation', hasAviCreds ? { openskyUser: config.openskyUser.trim(), openskyPass: config.openskyPass.trim() } : null),
    fetchEdgeFeed('maritime'),
    fetchEdgeFeed('events', hasFirmsKey ? { firmsKey: config.firmsKey.trim() } : null),
  ];
  const shouldFetchWindy = hasWindyKey || edgeState.hasWindyKey;
  if (shouldFetchWindy) {
    tasks.push(fetchEdgeFeed('cameras_windy', hasWindyKey ? { windyKey: config.windyKey.trim() } : null));
  }

  const results = await Promise.allSettled(tasks);
  const [camDotRes, camNaRes, camIntlRes, aviRes, marRes, evtRes, camWindyRes] = results;

  for (const r of [camDotRes, camNaRes, camIntlRes, camWindyRes]) {
    if (r && r.status === 'fulfilled' && r.value) {
      engines.cameraIndex.applyExternalLive(r.value);
    }
  }
  if (aviRes.status === 'fulfilled' && aviRes.value) {
    engines.aviationEngine.applyExternalLive(aviRes.value);
  }
  if (marRes.status === 'fulfilled' && marRes.value) {
    engines.maritimeEngine.applyExternalLive(marRes.value);
  }
  if (evtRes.status === 'fulfilled' && evtRes.value) {
    engines.fireEventsEngine.applyExternalLive(evtRes.value);
  }

  edgeState.lastGlobalSync = new Date().toISOString();
  return {
    ok: true,
    summary: {
      syncedAt: edgeState.lastGlobalSync,
      cameras: {
        synced: engines.cameraIndex.liveExternal.length,
        dot: camDotRes.status === 'fulfilled' ? camDotRes.value?.cameras?.length || 0 : 0,
        openDataNA: camNaRes.status === 'fulfilled' ? camNaRes.value?.cameras?.length || 0 : 0,
        openDataIntl: camIntlRes.status === 'fulfilled' ? camIntlRes.value?.cameras?.length || 0 : 0,
        windy: camWindyRes && camWindyRes.status === 'fulfilled' ? camWindyRes.value?.cameras?.length || 0 : 0,
      },
      aviation: aviRes.status === 'fulfilled' ? { synced: aviRes.value?.flights?.length || 0 } : { synced: 0 },
      maritime: marRes.status === 'fulfilled' ? { synced: marRes.value?.vessels?.length || 0 } : { synced: 0 },
      firesEvents: evtRes.status === 'fulfilled' ? {
        usgs: evtRes.value?.usgs?.length || 0,
        eonet: evtRes.value?.eonet?.length || 0,
        firms: evtRes.value?.firms?.length || 0,
      } : { usgs: 0, eonet: 0, firms: 0 },
    },
  };
}

export const api = {
  isEdgeMode() {
    return edgeState.enabled;
  },

  async getBootstrap() {
    if (edgeState.enabled) {
      const engines = await ensureEdgeEngines();
      return buildEdgeBootstrap(engines);
    }
    const res = await fetchJson('/api/bootstrap');
    if (res && res.mode === 'cloudflare_edge') {
      edgeState.enabled = true;
      edgeState.hasFirmsKey = Boolean(res.hasFirmsKey);
      edgeState.hasOpenSkyAuth = Boolean(res.hasOpenSkyAuth);
      edgeState.hasWindyKey = Boolean(res.hasWindyKey);
      const engines = await ensureEdgeEngines();
      return buildEdgeBootstrap(engines);
    }
    return res;
  },

  async getBasemap() {
    if (edgeState.enabled) {
      const engines = await ensureEdgeEngines();
      return { landmass: engines.WORLD_LANDMASS, graticule: engines.WORLD_GRATICULE };
    }
    return fetchJson('/api/basemap');
  },

  async getCamerasViewport({ west, south, east, north, zoom, filter, category }) {
    if (edgeState.enabled) {
      const { cameraIndex } = await ensureEdgeEngines();
      return cameraIndex.queryViewport({
        west,
        south,
        east,
        north,
        zoom,
        filter: filter || 'all',
        category: category || 'all',
      });
    }
    if (camAbortController) camAbortController.abort();
    camAbortController = new AbortController();
    const params = new URLSearchParams({
      west: west.toFixed(4),
      south: south.toFixed(4),
      east: east.toFixed(4),
      north: north.toFixed(4),
      zoom: zoom.toFixed(2),
      filter: filter || 'all',
      category: category || 'all',
    });
    return fetchJson(`/api/cameras/viewport?${params}`, { signal: camAbortController.signal });
  },

  async getCameraById(id) {
    if (edgeState.enabled) {
      const { cameraIndex } = await ensureEdgeEngines();
      const cam = cameraIndex.getById(id);
      if (!cam) throw new Error('HTTP 404');
      return cam;
    }
    return fetchJson(`/api/cameras/${encodeURIComponent(id)}`);
  },

  async getFeaturedCameras(region = 'all') {
    if (edgeState.enabled) {
      const { cameraIndex } = await ensureEdgeEngines();
      return { cameras: cameraIndex.getFeaturedList(region), stats: cameraIndex.stats };
    }
    return fetchJson(`/api/cameras/featured?region=${encodeURIComponent(region)}`);
  },

  async getFlights(category = 'all') {
    if (edgeState.enabled) {
      const { aviationEngine } = await ensureEdgeEngines();
      return aviationEngine.getAll({ category });
    }
    return fetchJson(`/api/flights?category=${encodeURIComponent(category)}`);
  },

  async getFlightById(id) {
    if (edgeState.enabled) {
      const { aviationEngine } = await ensureEdgeEngines();
      const fl = aviationEngine.getById(id);
      if (!fl) throw new Error('HTTP 404');
      return fl;
    }
    return fetchJson(`/api/flights/${encodeURIComponent(id)}`);
  },

  async getVessels(mode = 'all') {
    if (edgeState.enabled) {
      const { maritimeEngine } = await ensureEdgeEngines();
      return maritimeEngine.getAll({ mode });
    }
    return fetchJson(`/api/vessels?mode=${encodeURIComponent(mode)}`);
  },

  async getVesselById(id) {
    if (edgeState.enabled) {
      const { maritimeEngine } = await ensureEdgeEngines();
      const v = maritimeEngine.getById(id);
      if (!v) throw new Error('HTTP 404');
      return v;
    }
    return fetchJson(`/api/vessels/${encodeURIComponent(id)}`);
  },

  async getFires({ minFrp = 0, confidence = 'all' } = {}) {
    if (edgeState.enabled) {
      const { fireEventsEngine } = await ensureEdgeEngines();
      return fireEventsEngine.getFires({ minFrp, confidence });
    }
    return fetchJson(`/api/fires?minFrp=${encodeURIComponent(minFrp)}&confidence=${encodeURIComponent(confidence)}`);
  },

  async getFireById(id) {
    if (edgeState.enabled) {
      const { fireEventsEngine } = await ensureEdgeEngines();
      const fire = fireEventsEngine.getFireById(id);
      if (!fire) throw new Error('HTTP 404');
      return fire;
    }
    return fetchJson(`/api/fires/${encodeURIComponent(id)}`);
  },

  async getEvents(category = 'all') {
    if (edgeState.enabled) {
      const { fireEventsEngine } = await ensureEdgeEngines();
      return fireEventsEngine.getEvents({ category });
    }
    return fetchJson(`/api/events?category=${encodeURIComponent(category)}`);
  },

  async getEventById(id) {
    if (edgeState.enabled) {
      const { fireEventsEngine } = await ensureEdgeEngines();
      const ev = fireEventsEngine.getEventById(id);
      if (!ev) throw new Error('HTTP 404');
      return ev;
    }
    return fetchJson(`/api/events/${encodeURIComponent(id)}`);
  },

  async search(query) {
    const q = (query || '').trim();
    if (edgeState.enabled) {
      if (q.length < 2) return { results: [] };
      const { cameraIndex, aviationEngine, maritimeEngine, fireEventsEngine } = await ensureEdgeEngines();
      return {
        query: q,
        results: [
          ...fireEventsEngine.search(q, 6),
          ...maritimeEngine.search(q, 6),
          ...aviationEngine.search(q, 6),
          ...cameraIndex.search(q, 8),
        ],
      };
    }
    if (searchAbortController) searchAbortController.abort();
    searchAbortController = new AbortController();
    return fetchJson(`/api/search?q=${encodeURIComponent(q)}`, { signal: searchAbortController.signal });
  },

  async getProximity(lat, lon, radius = 100) {
    if (edgeState.enabled) {
      const radiusKm = Math.max(10, Math.min(500, Number(radius) || 100));
      const { cameraIndex, aviationEngine, maritimeEngine, fireEventsEngine } = await ensureEdgeEngines();
      return {
        center: { lat, lon },
        radiusKm,
        cameras: cameraIndex.findNearby(lat, lon, radiusKm, 10),
        flights: aviationEngine.findNearby(lat, lon, radiusKm, 8),
        vessels: maritimeEngine.findNearby(lat, lon, radiusKm, 8),
        fires: fireEventsEngine.findNearbyFires(lat, lon, radiusKm, 8),
      };
    }
    return fetchJson(`/api/proximity?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&radius=${radius}`);
  },

  async syncLive(config = {}) {
    if (edgeState.enabled) {
      return syncEdgeFeeds(config);
    }
    return fetchJson('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
  },
};
