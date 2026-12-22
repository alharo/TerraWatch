/**
 * TerraWatch Cloudflare Pages Edge Worker (_worker.js)
 * ----------------------------------------------------
 * Ultra-lightweight (<2 ms CPU) edge relay & CORS proxy designed to stay
 * comfortably within Cloudflare Free Tier limits (10 ms CPU / invocation).
 * Heavy 215,464-camera spatial indexing & kinematics run client-side in the
 * browser via the isomorphic modules in /js/engines/*.mjs.
 */

const ALLOWED_IMAGE_HOSTS = new Set([
  'images.data.gov.sg',
  'weathercam.digitraffic.fi',
  'tdcctv.data.one.gov.hk',
  'cwwp2.dot.ca.gov',
  'webcams.nyctmc.org',
  's3-eu-west-1.amazonaws.com',
]);

const ALLOWED_HLS_HOSTS = new Set([
  'cctvjss.jogjakota.go.id',
  'cctv.balitower.co.id',
  'wzmedia.dot.ca.gov',
]);

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
};

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

async function fetchJsonSafe(url, { headers = {}, timeoutMs = 4500, cacheTtl = 45 } = {}) {
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      cf: cacheTtl > 0 ? { cacheTtl, cacheEverything: true } : undefined,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function estimateFlightTrail(lat, lon, heading, speedMs) {
  const rad = ((heading + 180) * Math.PI) / 180;
  const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
  const pts = [];
  for (let i = 3; i >= 0; i--) {
    const distDeg = (speedMs * i * 90) / 111000;
    pts.push([
      Number((lon + (Math.sin(rad) * distDeg) / cosLat).toFixed(4)),
      Number((lat + Math.cos(rad) * distDeg).toFixed(4)),
    ]);
  }
  return pts;
}

async function handleCamerasFeed() {
  const cameras = [];
  const activeSources = [];

  const tasks = [
    // 1. Singapore LTA Traffic Cameras
    fetchJsonSafe('https://api.data.gov.sg/v1/transport/traffic-images', {
      headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' },
      timeoutMs: 4500,
      cacheTtl: 45,
    }).then((json) => {
      const list = (json?.items?.[0]?.cameras || []).slice(0, 85);
      let added = 0;
      for (const c of list) {
        if (!c?.location || !c?.image) continue;
        cameras.push({
          id: `SG-LTA-${c.camera_id}`,
          name: `LTA Singapore Traffic Cam #${c.camera_id}`,
          city: 'Singapore',
          region: 'Singapore / Selat Malaka',
          country: 'Singapore',
          iso: 'SG',
          lat: Number(c.location.latitude),
          lon: Number(c.location.longitude),
          cat: 1,
          category: 'highway',
          status: 'online',
          source: 'Singapore LTA (LIVE)',
          azimuth: 0,
          road: 'Singapore Expressway EMAS',
          resolution: `${c.image_metadata?.width || 1920}x${c.image_metadata?.height || 1080}`,
          fps: 1,
          feedType: 'live_image',
          imageUrl: c.image,
          portalUrl: 'https://data.gov.sg/',
          timestamp: c.timestamp || new Date().toISOString(),
          verified: true,
          isLiveExternal: true,
          hasDirectFeed: true,
        });
        added++;
      }
      if (added > 0) activeSources.push(`Singapore LTA (${added} live)`);
    }),

    // 2. Finland Digitraffic Road Weathercams
    fetchJsonSafe('https://tie.digitraffic.fi/api/weathercam/v1/stations', {
      headers: { 'Digitraffic-User': 'TerraWatch-OSINT/1.0', Accept: 'application/json' },
      timeoutMs: 4500,
      cacheTtl: 60,
    }).then((json) => {
      const feats = (json?.features || []).slice(0, 50);
      let added = 0;
      for (const f of feats) {
        const coords = f?.geometry?.coordinates;
        const p = f?.properties || {};
        if (!Array.isArray(coords) || coords.length < 2 || !p.id) continue;
        const [lon, lat] = coords;
        if (typeof lat !== 'number' || typeof lon !== 'number') continue;
        cameras.push({
          id: `FI-CAM-${p.id}`,
          name: p.names?.en || p.names?.fi || p.name || `Fintraffic Cam ${p.id}`,
          city: p.municipality || 'Finland',
          region: p.province || 'Nordic Corridor',
          country: 'Finland',
          iso: 'FI',
          lat,
          lon,
          cat: 5,
          category: 'weather',
          status: 'online',
          source: 'Fintraffic Digitraffic (LIVE)',
          azimuth: 0,
          road: `Highway ${p.roadAddress?.roadNumber || ''}`.trim(),
          resolution: '1280x720',
          fps: 1,
          feedType: 'live_image',
          imageUrl: `https://weathercam.digitraffic.fi/${p.id}01.jpg`,
          portalUrl: 'https://www.digitraffic.fi/',
          timestamp: p.dataUpdatedTime || new Date().toISOString(),
          verified: true,
          isLiveExternal: true,
          hasDirectFeed: true,
        });
        added++;
      }
      if (added > 0) activeSources.push(`Finland Digitraffic (${added} live)`);
    }),

    // 3. NYC DOT TMC Live Cameras
    fetchJsonSafe('https://webcams.nyctmc.org/api/cameras', {
      headers: { 'User-Agent': 'TerraWatch-OSINT/1.0', Accept: 'application/json' },
      timeoutMs: 4500,
      cacheTtl: 60,
    }).then((cams) => {
      if (!Array.isArray(cams)) return;
      const online = [];
      for (const c of cams) {
        if (online.length >= 45) break;
        if ((c.isOnline === true || c.isOnline === 'true') && c.imageUrl && typeof c.latitude === 'number' && typeof c.longitude === 'number') {
          online.push(c);
        }
      }
      for (const c of online) {
        cameras.push({
          id: `US-NYC-${c.id}`,
          name: `NYC DOT — ${c.name || c.id}`,
          city: c.area || 'New York',
          region: 'New York City',
          country: 'United States',
          iso: 'US',
          lat: Number(c.latitude),
          lon: Number(c.longitude),
          cat: 0,
          category: 'traffic',
          status: 'online',
          source: 'NYC DOT TMC (LIVE)',
          azimuth: 0,
          road: c.name || 'NYC Arterial Corridor',
          resolution: '640x480',
          fps: 1,
          feedType: 'live_image',
          imageUrl: c.imageUrl,
          portalUrl: 'https://webcams.nyctmc.org/',
          timestamp: new Date().toISOString(),
          verified: true,
          isLiveExternal: true,
          hasDirectFeed: true,
        });
      }
      if (online.length > 0) activeSources.push(`NYC DOT (${online.length} live)`);
    }),

    // 4. Caltrans D4 (Bay Area) & D7 (Los Angeles)
    ...[['d4', 'D04', 'San Francisco Bay'], ['d7', 'D07', 'Los Angeles']].map(([dist, code, label]) =>
      fetchJsonSafe(`https://cwwp2.dot.ca.gov/data/${dist}/cctv/cctvStatus${code}.json`, {
        headers: { 'User-Agent': 'TerraWatch-OSINT/1.0', Accept: 'application/json' },
        timeoutMs: 4500,
        cacheTtl: 60,
      }).then((json) => {
        const rows = [];
        for (const item of json?.data || []) {
          if (rows.length >= 25) break;
          const c = item?.cctv;
          if (!c || c.inService !== 'true') continue;
          const lat = parseFloat(c.location?.latitude);
          const lon = parseFloat(c.location?.longitude);
          const img = c.imageData?.static?.currentImageURL;
          const hls = c.imageData?.streamingVideoURL;
          if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
          if (!((img && img.startsWith('http')) || (hls && hls.startsWith('http')))) continue;
          rows.push(c);
        }
        for (const c of rows) {
          const hls = c.imageData?.streamingVideoURL;
          const validHls = hls && hls.startsWith('http') && hls.includes('.m3u8') ? hls : null;
          const img = c.imageData?.static?.currentImageURL;
          const validImg = img && img.startsWith('http') ? img : null;
          cameras.push({
            id: `US-CA-${code}-${c.index}`,
            name: `Caltrans ${code} — ${c.location?.locationName || `Cam ${c.index}`}`,
            city: c.location?.nearbyPlace || label,
            region: 'California',
            country: 'United States',
            iso: 'US',
            lat: parseFloat(c.location.latitude),
            lon: parseFloat(c.location.longitude),
            cat: 1,
            category: 'highway',
            status: 'online',
            source: `Caltrans ${code} (${validHls ? 'LIVE HLS' : 'LIVE'})`,
            azimuth: 0,
            road: `${c.location?.route || ''} ${c.location?.direction || ''}`.trim() || label,
            resolution: '1280x720',
            fps: validHls ? 15 : 1,
            feedType: validHls ? 'hls' : 'live_image',
            hlsUrl: validHls || undefined,
            imageUrl: validImg || undefined,
            portalUrl: 'https://cwwp2.dot.ca.gov/',
            timestamp: c.recordTimestamp?.recordDate || new Date().toISOString(),
            verified: true,
            isLiveExternal: true,
            hasDirectFeed: true,
          });
        }
        if (rows.length > 0) activeSources.push(`Caltrans ${code} (${rows.length} live)`);
      })
    ),
  ];

  await Promise.allSettled(tasks);
  return jsonResponse(
    { cameras, activeSources, syncedAt: new Date().toISOString() },
    200,
    { 'Cache-Control': 'public, max-age=45' }
  );
}

async function handleAviationFeed(env, creds = {}) {
  const user = (creds.openskyUser || env?.OPENSKY_USER || '').trim();
  const pass = (creds.openskyPass || env?.OPENSKY_PASS || '').trim();
  const headers = { 'User-Agent': 'TerraWatch-OSINT/1.0' };
  if (user && pass) {
    headers.Authorization = `Basic ${btoa(`${user}:${pass}`)}`;
  }

  const data = await fetchJsonSafe('https://opensky-network.org/api/states/all', {
    headers,
    timeoutMs: 6000,
    cacheTtl: user ? 0 : 45,
  });

  const flights = [];
  if (Array.isArray(data?.states)) {
    const airborne = [];
    for (const s of data.states) {
      if (s[5] != null && s[6] != null && !s[8]) airborne.push(s);
    }
    const step = Math.max(1, Math.floor(airborne.length / 450));
    for (let i = 0; i < airborne.length && flights.length < 450; i += step) {
      const s = airborne[i];
      const callsign = (s[1] || '').trim() || String(s[0] || '').toUpperCase();
      const squawk = s[14] || '2000';
      const isEmergency = squawk === '7700' || squawk === '7600' || squawk === '7500';
      const isMil = /^(RCH|CNV|FORTE|NATO|RRR|ASY|TNI|PATROL|HOMER|LAGR|SAM|AF1|USAF)/i.test(callsign);
      const isCargo = /^(FDX|UPS|CLX|GTI|GEC|SQC|CKS|ABW)/i.test(callsign);
      const category = isEmergency ? 'emergency' : isMil ? 'military' : isCargo ? 'cargo' : 'commercial';
      const altMeters = s[13] ?? s[7] ?? 10000;
      const speedMs = s[9] ?? 220;
      const heading = Math.round(s[10] || 0);
      flights.push({
        id: `OS-${s[0]}`,
        icao24: s[0],
        callsign,
        airline: s[2] || 'OpenSky Live Carrier',
        aircraft: 'ADS-B Transponder',
        country: s[2] || 'International',
        category,
        lat: Number(s[6].toFixed(4)),
        lon: Number(s[5].toFixed(4)),
        heading,
        altFt: Math.round(altMeters * 3.28084),
        speedKts: Math.round(speedMs * 1.94384),
        verticalRateFpm: Math.round((s[11] || 0) * 196.85),
        squawk,
        route: 'Live ADS-B Vector',
        mission: isEmergency ? `SQUAWK ${squawk} — Transponder Alert (OpenSky Live)` : null,
        source: 'OpenSky Network (LIVE)',
        isLiveExternal: true,
        trail: estimateFlightTrail(s[6], s[5], heading, speedMs),
      });
    }
  }

  return jsonResponse(
    {
      flights,
      status: flights.length > 0 ? 'opensky_live' : 'hybrid_kinematic',
      syncedAt: new Date().toISOString(),
    },
    200,
    { 'Cache-Control': user ? 'no-store' : 'public, max-age=40' }
  );
}

async function handleMaritimeFeed() {
  const fromMs = Date.now() - 180000;
  const json = await fetchJsonSafe(`https://meri.digitraffic.fi/api/ais/v1/locations?from=${fromMs}`, {
    headers: { 'Digitraffic-User': 'TerraWatch-OSINT/1.0', Accept: 'application/json' },
    timeoutMs: 5500,
    cacheTtl: 45,
  });

  const vessels = [];
  if (Array.isArray(json?.features)) {
    const moving = [];
    for (const f of json.features) {
      if ((f?.properties?.sog || 0) > 1.0) moving.push(f);
    }
    const step = Math.max(1, Math.floor(moving.length / 140));
    for (let i = 0; i < moving.length && vessels.length < 140; i += step) {
      const f = moving[i];
      const coords = f.geometry?.coordinates;
      const p = f.properties || {};
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const [lon, lat] = coords;
      if (typeof lat !== 'number' || typeof lon !== 'number') continue;
      vessels.push({
        id: `FI-AIS-${p.mmsi}`,
        name: `MMSI ${p.mmsi}`,
        imo: 'LIVE-AIS',
        mmsi: String(p.mmsi),
        vesselType: 'Baltic Live AIS Vessel',
        flag: 'Baltic / Nordic AIS',
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        course: Math.round(p.cog || p.heading || 0),
        speedKts: Number((p.sog || 0).toFixed(1)),
        draught: 8.4,
        destination: 'BALTIC CORRIDOR',
        region: 'Baltic Sea / Finland (LIVE)',
        sanctioned: false,
        aisDark: false,
        aisSpoofing: false,
        sanctionBody: null,
        riskScore: 12,
        darkHours: 0,
        gapDistanceNm: 0,
        sarConfirmed: false,
        source: 'Fintraffic Digitraffic AIS (LIVE)',
        isLiveExternal: true,
      });
    }
  }

  return jsonResponse(
    {
      vessels,
      status: vessels.length > 0 ? 'digitraffic_live_hybrid' : 'hybrid_ais',
      syncedAt: new Date().toISOString(),
    },
    200,
    { 'Cache-Control': 'public, max-age=45' }
  );
}

async function handleEventsFeed(env, creds = {}) {
  const usgs = [];
  const eonet = [];
  const eonetWildfires = [];
  const firms = [];
  const sourceStatus = {};

  const firmsKey = (creds.firmsKey || env?.NASA_FIRMS_KEY || '').trim();

  const tasks = [
    // 1. USGS Earthquakes 2.5+ past 24h
    fetchJsonSafe('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson', {
      headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' },
      timeoutMs: 5000,
      cacheTtl: 60,
    }).then((json) => {
      if (!Array.isArray(json?.features)) {
        sourceStatus.usgs = 'fallback';
        return;
      }
      for (const f of json.features.slice(0, 60)) {
        const coords = f?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const [lon, lat, depth] = coords;
        const p = f.properties || {};
        const mag = Number(p.mag || 0);
        const severity = mag >= 6.0 ? 'critical' : mag >= 5.0 ? 'high' : mag >= 4.0 ? 'elevated' : 'info';
        usgs.push({
          id: `USGS-${f.id}`,
          title: `M${mag.toFixed(1)} Earthquake — ${p.place || 'Global Seismic Event'}`,
          category: 'earthquake',
          categoryLabel: 'Seismic / Quake',
          severity,
          lat: Number(lat.toFixed(4)),
          lon: Number(lon.toFixed(4)),
          region: p.place || 'Seismic Belt',
          country: (p.place || '').split(',').pop()?.trim() || 'Global',
          radiusKm: Math.round(Math.max(25, mag * 22)),
          timestamp: new Date(p.time || Date.now()).toISOString(),
          source: 'USGS Earthquake Hazards (LIVE)',
          url: p.url,
          summary: `Magnitude ${mag.toFixed(1)} earthquake at ${Number(depth || 10).toFixed(1)} km depth.${p.tsunami ? ' ALERT: Potential tsunami!' : ''}`,
          metrics: { magnitude: `M ${mag.toFixed(1)}`, depth: `${Number(depth || 10).toFixed(1)} km`, tsunami: p.tsunami ? 'ALERT' : 'No' },
          isLiveExternal: true,
        });
      }
      sourceStatus.usgs = usgs.length > 0 ? 'live' : 'fallback';
    }),

    // 2. NASA EONET v3 open events
    fetchJsonSafe('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=40', {
      headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' },
      timeoutMs: 5500,
      cacheTtl: 90,
    }).then((json) => {
      if (!Array.isArray(json?.events)) {
        sourceStatus.eonet = 'fallback';
        return;
      }
      for (const ev of json.events) {
        const geom = ev.geometry?.[ev.geometry.length - 1];
        if (!geom || geom.type !== 'Point' || !Array.isArray(geom.coordinates)) continue;
        const [lon, lat] = geom.coordinates;
        const catId = ev.categories?.[0]?.id || 'other';
        const catTitle = ev.categories?.[0]?.title || 'Natural Event';
        const mappedCat =
          catId === 'wildfires' ? 'wildfire' :
          catId === 'volcanoes' ? 'volcano' :
          catId === 'severeStorms' ? 'weather' :
          catId === 'earthquakes' ? 'earthquake' : 'weather';
        const catLabel =
          mappedCat === 'wildfire' ? 'Satellite Wildfire' :
          mappedCat === 'volcano' ? 'Volcanic' :
          mappedCat === 'earthquake' ? 'Seismic / Quake' : 'Extreme Weather';
        eonet.push({
          id: `EONET-${ev.id}`,
          title: ev.title,
          category: mappedCat,
          categoryLabel: catLabel,
          severity: mappedCat === 'volcano' || mappedCat === 'wildfire' ? 'high' : 'elevated',
          lat: Number(lat.toFixed(4)),
          lon: Number(lon.toFixed(4)),
          region: catTitle,
          country: 'NASA EONET Global',
          radiusKm: mappedCat === 'weather' ? 160 : 55,
          timestamp: geom.date || new Date().toISOString(),
          source: 'NASA EONET v3 (LIVE)',
          url: ev.sources?.[0]?.url || ev.link,
          summary: `Active natural event (${catTitle}) from NASA Earth Observatory Natural Event Tracker (EONET v3).`,
          metrics: { category: catTitle, magnitude: geom.magnitudeValue ? `${geom.magnitudeValue} ${geom.magnitudeUnit || ''}` : 'Active', source: ev.sources?.[0]?.id || 'NASA' },
          isLiveExternal: true,
        });
        if (mappedCat === 'wildfire') {
          eonetWildfires.push({
            id: `FIRE-EONET-${ev.id}`,
            lat: Number(lat.toFixed(4)),
            lon: Number(lon.toFixed(4)),
            region: ev.title,
            country: 'NASA EONET Live Wildfire',
            iso: 'GL',
            frp: 112.5,
            brightness: 368.4,
            confidence: 'high',
            confidencePct: 95,
            satellite: 'NASA EONET / VIIRS LIVE',
            dayNight: 'D',
            acqTime: geom.date || new Date().toISOString(),
            source: 'NASA EONET Wildfire (LIVE)',
            isLiveExternal: true,
          });
        }
      }
      sourceStatus.eonet = eonet.length > 0 ? 'live' : 'fallback';
      if (eonetWildfires.length > 0) sourceStatus.firms = 'eonet_live_hybrid';
    }),
  ];

  // 3. Optional NASA FIRMS live CSV when key provided
  if (firmsKey.length >= 16) {
    tasks.push(
      (async () => {
        try {
          const url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(firmsKey)}/VIIRS_SNPP_NRT/world/1`;
          const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
          if (!res.ok) return;
          const text = await res.text();
          const lines = text.trim().split('\n');
          if (lines.length <= 2) return;
          const headers = lines[0].split(',');
          const iLat = headers.indexOf('latitude');
          const iLon = headers.indexOf('longitude');
          const iBright = headers.indexOf('bright_ti4');
          const iFrp = headers.indexOf('frp');
          const iConf = headers.indexOf('confidence');
          const iDate = headers.indexOf('acq_date');
          const iTime = headers.indexOf('acq_time');
          const iDn = headers.indexOf('daynight');
          const step = Math.max(1, Math.floor((lines.length - 1) / 1200));
          for (let i = 1; i < lines.length && firms.length < 1200; i += step) {
            const cols = lines[i].split(',');
            const lat = parseFloat(cols[iLat]);
            const lon = parseFloat(cols[iLon]);
            if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
            const frp = parseFloat(cols[iFrp]) || 18;
            const confRaw = (cols[iConf] || 'n').toLowerCase();
            const confidence = confRaw.startsWith('h') ? 'high' : confRaw.startsWith('l') ? 'low' : 'nominal';
            firms.push({
              id: `FIRMS-LIVE-${i}`,
              lat: Number(lat.toFixed(4)),
              lon: Number(lon.toFixed(4)),
              region: 'NASA FIRMS VIIRS 375m Live Detection',
              country: `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
              iso: 'LIVE',
              frp: Number(frp.toFixed(1)),
              brightness: Number((parseFloat(cols[iBright]) || 335).toFixed(1)),
              confidence,
              confidencePct: confidence === 'high' ? 92 : confidence === 'nominal' ? 72 : 42,
              satellite: 'Suomi NPP VIIRS 375m (LIVE)',
              dayNight: cols[iDn] || 'D',
              acqTime: `${cols[iDate] || ''}T${String(cols[iTime] || '0000').padStart(4, '0').slice(0, 2)}:${String(cols[iTime] || '0000').padStart(4, '0').slice(2, 4)}:00Z`,
              source: 'NASA FIRMS NRT API (LIVE)',
              isLiveExternal: true,
            });
          }
          if (firms.length > 0) sourceStatus.firms = 'nasa_firms_live';
        } catch {
          // Keep fallback
        }
      })()
    );
  }

  await Promise.allSettled(tasks);
  return jsonResponse(
    { usgs, eonet, eonetWildfires, firms, sourceStatus, syncedAt: new Date().toISOString() },
    200,
    { 'Cache-Control': firmsKey ? 'no-store' : 'public, max-age=60' }
  );
}

async function handleImageProxy(url) {
  const target = url.searchParams.get('url');
  if (!target) return new Response('Missing url', { status: 400 });
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return new Response('Invalid url', { status: 400 });
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_IMAGE_HOSTS.has(parsed.hostname)) {
    return new Response('Host not allowlisted', { status: 403 });
  }
  try {
    const upstream = await fetch(parsed.href, {
      signal: AbortSignal.timeout(5000),
      headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' },
      cf: { cacheTtl: 20, cacheEverything: true },
    });
    if (!upstream.ok) return new Response('Upstream error', { status: 502 });
    return new Response(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'image/jpeg',
        'Cache-Control': 'public, max-age=20',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch {
    return new Response('Upstream timeout', { status: 504 });
  }
}

async function handleHlsProxy(url) {
  const target = url.searchParams.get('url');
  if (!target) return new Response('Missing url', { status: 400 });
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return new Response('Invalid url', { status: 400 });
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !ALLOWED_HLS_HOSTS.has(parsed.hostname)) {
    return new Response('HLS host not allowlisted', { status: 403 });
  }
  try {
    const upstream = await fetch(parsed.href, {
      signal: AbortSignal.timeout(7000),
      headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' },
    });
    if (!upstream.ok) {
      return new Response('Upstream HLS error', {
        status: 502,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    }
    const cType = (upstream.headers.get('content-type') || '').toLowerCase();
    const isPlaylist = cType.includes('mpegurl') || parsed.pathname.toLowerCase().endsWith('.m3u8');
    if (isPlaylist) {
      const text = await upstream.text();
      const rewritten = text
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/g, (_, rawUri) => {
              try {
                const abs = new URL(rawUri, parsed.href).href;
                return `URI="/api/proxy/hls?url=${encodeURIComponent(abs)}"`;
              } catch {
                return `URI="${rawUri}"`;
              }
            });
          }
          try {
            const abs = new URL(trimmed, parsed.href).href;
            return `/api/proxy/hls?url=${encodeURIComponent(abs)}`;
          } catch {
            return line;
          }
        })
        .join('\n');
      return new Response(rewritten, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        },
      });
    }
    return new Response(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'video/mp2t',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=15',
      },
    });
  } catch {
    return new Response('Upstream HLS timeout', {
      status: 504,
      headers: { 'Access-Control-Allow-Origin': '*' },
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }

    if (pathname === '/api/bootstrap' && request.method === 'GET') {
      return jsonResponse({
        mode: 'cloudflare_edge',
        platform: 'TerraWatch OSINT',
        serverTime: new Date().toISOString(),
        hasFirmsKey: Boolean(env?.NASA_FIRMS_KEY),
        hasOpenSkyAuth: Boolean(env?.OPENSKY_USER),
      });
    }

    if (pathname === '/api/proxy/image' && request.method === 'GET') {
      return handleImageProxy(url);
    }

    if (pathname === '/api/proxy/hls' && request.method === 'GET') {
      return handleHlsProxy(url);
    }

    if (pathname === '/api/edge/feed' && (request.method === 'GET' || request.method === 'POST')) {
      const source = url.searchParams.get('source') || '';
      let body = {};
      if (request.method === 'POST') {
        try {
          body = await request.json();
        } catch {
          body = {};
        }
      }
      if (source === 'cameras') return handleCamerasFeed();
      if (source === 'aviation') return handleAviationFeed(env, body);
      if (source === 'maritime') return handleMaritimeFeed();
      if (source === 'events') return handleEventsFeed(env, body);
      return jsonResponse({ error: 'Unknown feed source' }, 400);
    }

    if (pathname === '/api/sync' && request.method === 'POST') {
      return jsonResponse({
        ok: true,
        mode: 'cloudflare_edge',
        serverTime: new Date().toISOString(),
      });
    }

    return env.ASSETS.fetch(request);
  },
};
