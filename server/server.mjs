/**
 * TerraWatch OSINT Platform — Backend Server (Node.js Native HTTP)
 * ----------------------------------------------------------------
 * Zero external server dependencies. Serves frontend, vendored MapLibre GL / HLS.js,
 * 215,420+ global CCTV spatial cluster API, real-time aviation/maritime/sanctions/dark-ship
 * APIs, satellite fire & global OSINT event feeds, tactical proximity sweep, and an
 * allowlisted live traffic camera snapshot proxy.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WORLD_LANDMASS, WORLD_GRATICULE } from '../public/js/engines/worldBasemap.mjs';
import { cameraIndex } from '../public/js/engines/cameraIndex.mjs';
import { aviationEngine } from '../public/js/engines/aviationEngine.mjs';
import { maritimeEngine } from '../public/js/engines/maritimeEngine.mjs';
import { fireEventsEngine } from '../public/js/engines/fireEventsEngine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const NODE_MODULES_DIR = path.join(ROOT_DIR, 'node_modules');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';

// Session-scoped optional API credentials (from env or UI settings)
const runtimeConfig = {
  firmsKey: process.env.NASA_FIRMS_KEY || '',
  openskyUser: process.env.OPENSKY_USER || '',
  openskyPass: process.env.OPENSKY_PASS || '',
  windyKey: process.env.WINDY_API_KEY || '',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

// Strict SSRF-safe allowlist for live public traffic camera snapshot proxying
const ALLOWED_IMAGE_HOSTS = new Set([
  'images.data.gov.sg',
  'weathercam.digitraffic.fi',
  'tdcctv.data.one.gov.hk',
  'cwwp2.dot.ca.gov',
  'webcams.nyctmc.org',
  's3-eu-west-1.amazonaws.com',
  'cctv.austinmobility.io',
  'trafficcam.calgary.ca',
  'opendata.toronto.ca',
  'traffic.ottawa.ca',
  'tripcheck.com',
  'atmsqf.iowadot.gov',
  'imgproxy.windy.com',
  'images-webcams.windy.com',
  'i.ytimg.com',
]);

// Strict allowlist for public HLS (.m3u8) live traffic streams
const ALLOWED_HLS_HOSTS = new Set([
  'cctvjss.jogjakota.go.id',
  'cctv.balitower.co.id',
  'wzmedia.dot.ca.gov',
]);

let syncInFlight = false;
let lastGlobalSync = null;

async function runLiveSync() {
  if (syncInFlight) return { status: 'already_running' };
  syncInFlight = true;
  try {
    const [camRes, aviRes, marRes, fireRes] = await Promise.allSettled([
      cameraIndex.syncLiveFeeds(runtimeConfig),
      aviationEngine.syncLiveOpenSky(runtimeConfig),
      maritimeEngine.syncLiveDigitraffic(),
      fireEventsEngine.syncLiveFeeds(runtimeConfig),
    ]);
    lastGlobalSync = new Date().toISOString();
    return {
      syncedAt: lastGlobalSync,
      cameras: camRes.status === 'fulfilled' ? camRes.value : { synced: 0 },
      aviation: aviRes.status === 'fulfilled' ? aviRes.value : { synced: 0 },
      maritime: marRes.status === 'fulfilled' ? marRes.value : { synced: 0 },
      firesEvents: fireRes.status === 'fulfilled' ? fireRes.value : { usgs: 0, eonet: 0, firms: 0 },
    };
  } finally {
    syncInFlight = false;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function serveFile(res, filePath) {
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': filePath.includes('node_modules') ? 'public, max-age=86400' : 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const VENDOR_MAP = {
  '/vendor/maplibre-gl.js': path.join(NODE_MODULES_DIR, 'maplibre-gl', 'dist', 'maplibre-gl.js'),
  '/vendor/maplibre-gl.css': path.join(NODE_MODULES_DIR, 'maplibre-gl', 'dist', 'maplibre-gl.css'),
  '/vendor/hls.min.js': path.join(NODE_MODULES_DIR, 'hls.js', 'dist', 'hls.min.js'),
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    // 1. Vendored local libraries (MapLibre GL JS v5 + HLS.js)
    if (VENDOR_MAP[pathname]) {
      return await serveFile(res, VENDOR_MAP[pathname]);
    }

    // 2. API Routes
    if (pathname === '/api/bootstrap' && req.method === 'GET') {
      const flights = aviationEngine.getAll();
      const vessels = maritimeEngine.getAll();
      const fires = fireEventsEngine.getFires();
      const events = fireEventsEngine.getEvents();
      return sendJson(res, 200, {
        platform: 'TerraWatch OSINT',
        serverTime: new Date().toISOString(),
        lastGlobalSync,
        hasFirmsKey: Boolean(runtimeConfig.firmsKey),
        hasOpenSkyAuth: Boolean(runtimeConfig.openskyUser),
        hasWindyKey: Boolean(runtimeConfig.windyKey),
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
      });
    }

    if (pathname === '/api/basemap' && req.method === 'GET') {
      return sendJson(res, 200, {
        landmass: WORLD_LANDMASS,
        graticule: WORLD_GRATICULE,
      });
    }

    if (pathname === '/api/cameras/viewport' && req.method === 'GET') {
      const west = parseFloat(url.searchParams.get('west') ?? '-180');
      const south = parseFloat(url.searchParams.get('south') ?? '-85');
      const east = parseFloat(url.searchParams.get('east') ?? '180');
      const north = parseFloat(url.searchParams.get('north') ?? '85');
      const zoom = parseFloat(url.searchParams.get('zoom') ?? '2');
      const filter = url.searchParams.get('filter') || 'all';
      const category = url.searchParams.get('category') || 'all';
      const geojson = cameraIndex.queryViewport({ west, south, east, north, zoom, filter, category });
      return sendJson(res, 200, geojson);
    }

    if (pathname === '/api/cameras/featured' && req.method === 'GET') {
      const region = url.searchParams.get('region') || 'all';
      return sendJson(res, 200, {
        cameras: cameraIndex.getFeaturedList(region),
        stats: cameraIndex.stats,
      });
    }

    if (pathname.startsWith('/api/cameras/') && req.method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/api/cameras/'.length));
      const cam = cameraIndex.getById(id);
      if (!cam) return sendJson(res, 404, { error: 'Camera not found' });
      return sendJson(res, 200, cam);
    }

    if (pathname === '/api/flights' && req.method === 'GET') {
      const category = url.searchParams.get('category') || 'all';
      return sendJson(res, 200, aviationEngine.getAll({ category }));
    }

    if (pathname.startsWith('/api/flights/') && req.method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/api/flights/'.length));
      const flight = aviationEngine.getById(id);
      if (!flight) return sendJson(res, 404, { error: 'Flight not found' });
      return sendJson(res, 200, flight);
    }

    if (pathname === '/api/vessels' && req.method === 'GET') {
      const mode = url.searchParams.get('mode') || 'all';
      return sendJson(res, 200, maritimeEngine.getAll({ mode }));
    }

    if (pathname.startsWith('/api/vessels/') && req.method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/api/vessels/'.length));
      const vessel = maritimeEngine.getById(id);
      if (!vessel) return sendJson(res, 404, { error: 'Vessel not found' });
      return sendJson(res, 200, vessel);
    }

    if (pathname === '/api/fires' && req.method === 'GET') {
      const minFrp = parseFloat(url.searchParams.get('minFrp') ?? '0');
      const confidence = url.searchParams.get('confidence') || 'all';
      return sendJson(res, 200, fireEventsEngine.getFires({ minFrp, confidence }));
    }

    if (pathname.startsWith('/api/fires/') && req.method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/api/fires/'.length));
      const fire = fireEventsEngine.getFireById(id);
      if (!fire) return sendJson(res, 404, { error: 'Fire hotspot not found' });
      return sendJson(res, 200, fire);
    }

    if (pathname === '/api/events' && req.method === 'GET') {
      const category = url.searchParams.get('category') || 'all';
      return sendJson(res, 200, fireEventsEngine.getEvents({ category }));
    }

    if (pathname.startsWith('/api/events/') && req.method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/api/events/'.length));
      const ev = fireEventsEngine.getEventById(id);
      if (!ev) return sendJson(res, 404, { error: 'Event not found' });
      return sendJson(res, 200, ev);
    }

    if (pathname === '/api/search' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim();
      if (q.length < 2) return sendJson(res, 200, { results: [] });
      const cameras = cameraIndex.search(q, 8);
      const flights = aviationEngine.search(q, 6);
      const vessels = maritimeEngine.search(q, 6);
      const eventsFires = fireEventsEngine.search(q, 6);
      return sendJson(res, 200, {
        query: q,
        results: [...eventsFires, ...vessels, ...flights, ...cameras],
      });
    }

    if (pathname === '/api/proximity' && req.method === 'GET') {
      const lat = parseFloat(url.searchParams.get('lat'));
      const lon = parseFloat(url.searchParams.get('lon'));
      const radiusKm = Math.max(10, Math.min(500, parseFloat(url.searchParams.get('radius') ?? '100')));
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        return sendJson(res, 400, { error: 'Invalid lat/lon coordinates' });
      }
      const cameras = cameraIndex.findNearby(lat, lon, radiusKm, 10);
      const flights = aviationEngine.findNearby(lat, lon, radiusKm, 8);
      const vessels = maritimeEngine.findNearby(lat, lon, radiusKm, 8);
      const fires = fireEventsEngine.findNearbyFires(lat, lon, radiusKm, 8);
      return sendJson(res, 200, {
        center: { lat, lon },
        radiusKm,
        cameras,
        flights,
        vessels,
        fires,
      });
    }

    if (pathname === '/api/sync' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (typeof body.firmsKey === 'string') runtimeConfig.firmsKey = body.firmsKey.trim();
      if (typeof body.openskyUser === 'string') runtimeConfig.openskyUser = body.openskyUser.trim();
      if (typeof body.openskyPass === 'string') runtimeConfig.openskyPass = body.openskyPass.trim();
      if (typeof body.windyKey === 'string') runtimeConfig.windyKey = body.windyKey.trim();
      const summary = await runLiveSync();
      return sendJson(res, 200, { ok: true, summary });
    }

    if (pathname === '/api/proxy/image' && req.method === 'GET') {
      const target = url.searchParams.get('url');
      if (!target) {
        res.writeHead(400);
        return res.end('Missing url');
      }
      let parsedUrl;
      try {
        parsedUrl = new URL(target);
      } catch {
        res.writeHead(400);
        return res.end('Invalid url');
      }
      if (parsedUrl.protocol !== 'https:' || !ALLOWED_IMAGE_HOSTS.has(parsedUrl.hostname)) {
        res.writeHead(403);
        return res.end('Host not allowlisted');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const upstream = await fetch(parsedUrl.href, {
        signal: controller.signal,
        headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' }
      });
      clearTimeout(timer);
      if (!upstream.ok) {
        res.writeHead(502);
        return res.end('Upstream error');
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': upstream.headers.get('content-type') || 'image/jpeg',
        'Cache-Control': 'public, max-age=20',
      });
      return res.end(buf);
    }

    if (pathname === '/api/proxy/hls' && req.method === 'GET') {
      const target = url.searchParams.get('url');
      if (!target) {
        res.writeHead(400);
        return res.end('Missing url');
      }
      let parsedUrl;
      try {
        parsedUrl = new URL(target);
      } catch {
        res.writeHead(400);
        return res.end('Invalid url');
      }
      if ((parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') || !ALLOWED_HLS_HOSTS.has(parsedUrl.hostname)) {
        res.writeHead(403);
        return res.end('HLS host not allowlisted');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      const upstream = await fetch(parsedUrl.href, {
        signal: controller.signal,
        headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' }
      });
      clearTimeout(timer);
      if (!upstream.ok) {
        res.writeHead(502, { 'Access-Control-Allow-Origin': '*' });
        return res.end('Upstream HLS error');
      }
      const cType = (upstream.headers.get('content-type') || '').toLowerCase();
      const isPlaylist = cType.includes('mpegurl') || parsedUrl.pathname.toLowerCase().endsWith('.m3u8');
      if (isPlaylist) {
        const text = await upstream.text();
        const rewritten = text.split(/\r?\n/).map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/g, (_, rawUri) => {
              try {
                const abs = new URL(rawUri, parsedUrl.href).href;
                return `URI="/api/proxy/hls?url=${encodeURIComponent(abs)}"`;
              } catch {
                return `URI="${rawUri}"`;
              }
            });
          }
          try {
            const abs = new URL(trimmed, parsedUrl.href).href;
            return `/api/proxy/hls?url=${encodeURIComponent(abs)}`;
          } catch {
            return line;
          }
        }).join('\n');
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        });
        return res.end(rewritten);
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': upstream.headers.get('content-type') || 'video/mp2t',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=15',
      });
      return res.end(buf);
    }

    // 3. Static Frontend Assets
    let relPath = pathname === '/' ? '/index.html' : pathname;
    relPath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.join(PUBLIC_DIR, relPath);
    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    return await serveFile(res, fullPath);
  } catch (err) {
    console.error('[TerraWatch] Request error:', err.message);
    sendJson(res, 500, { error: 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[TerraWatch OSINT] Server active at http://${HOST}:${PORT}`);
  console.log(`[TerraWatch OSINT] Indexed ${cameraIndex.stats.total.toLocaleString('en-US')} public cameras (${cameraIndex.stats.indonesia.toLocaleString('en-US')} in Indonesia)`);
  // Non-blocking background live feed synchronization
  runLiveSync().then((res) => {
    console.log('[TerraWatch OSINT] Initial sync completed:', JSON.stringify(res));
  }).catch(() => {});
  setInterval(() => {
    runLiveSync().catch(() => {});
  }, 120000);
});
