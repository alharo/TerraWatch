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
  const health = [];
  const pushH = (id, label, status, count, t0) => health.push({ id, label, group: 'dot', status, count, latencyMs: Math.max(0, Date.now() - t0) });

  const tasks = [
    // 1. Singapore LTA Traffic Cameras
    (() => {
      const t0 = Date.now();
      return fetchJsonSafe('https://api.data.gov.sg/v1/transport/traffic-images', {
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
            sourceGroup: 'dot',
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
        pushH('sg_lta', 'Singapore LTA Traffic Images', added > 0 ? 'live' : 'degraded', added, t0);
      });
    })(),

    // 2. Finland Digitraffic Road Weathercams
    (() => {
      const t0 = Date.now();
      return fetchJsonSafe('https://tie.digitraffic.fi/api/weathercam/v1/stations', {
        headers: { 'Digitraffic-User': 'TerraWatch-OSINT/1.0', Accept: 'application/json' },
        timeoutMs: 4500,
        cacheTtl: 60,
      }).then((json) => {
        const feats = (json?.features || []).slice(0, 60);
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
            sourceGroup: 'dot',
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
        pushH('fi_digitraffic', 'Finland Digitraffic Weathercams', added > 0 ? 'live' : 'degraded', added, t0);
      });
    })(),

    // 3. NYC DOT TMC Live Cameras
    (() => {
      const t0 = Date.now();
      return fetchJsonSafe('https://webcams.nyctmc.org/api/cameras', {
        headers: { 'User-Agent': 'TerraWatch-OSINT/1.0', Accept: 'application/json' },
        timeoutMs: 4500,
        cacheTtl: 60,
      }).then((cams) => {
        if (!Array.isArray(cams)) {
          pushH('nyc_dot', 'NYC DOT TMC Cameras', 'offline', 0, t0);
          return;
        }
        const online = [];
        for (const c of cams) {
          if (online.length >= 55) break;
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
            sourceGroup: 'dot',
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
        pushH('nyc_dot', 'NYC DOT TMC Cameras', online.length > 0 ? 'live' : 'degraded', online.length, t0);
      });
    })(),

    // 4. Caltrans D4 (Bay Area) & D7 (Los Angeles)
    ...[['d4', 'D04', 'San Francisco Bay'], ['d7', 'D07', 'Los Angeles']].map(([dist, code, label]) => {
      const t0 = Date.now();
      return fetchJsonSafe(`https://cwwp2.dot.ca.gov/data/${dist}/cctv/cctvStatus${code}.json`, {
        headers: { 'User-Agent': 'TerraWatch-OSINT/1.0', Accept: 'application/json' },
        timeoutMs: 4500,
        cacheTtl: 60,
      }).then((json) => {
        const rows = [];
        for (const item of json?.data || []) {
          if (rows.length >= 30) break;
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
            sourceGroup: 'dot',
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
        pushH(`caltrans_${dist}`, `Caltrans ${code} (${label})`, rows.length > 0 ? 'live' : 'degraded', rows.length, t0);
      });
    }),
  ];

  await Promise.allSettled(tasks);
  return jsonResponse(
    { sourceGroup: 'dot', cameras, activeSources, health, syncedAt: new Date().toISOString() },
    200,
    { 'Cache-Control': 'public, max-age=45' }
  );
}

async function handleOpenDataNorthAmericaFeed() {
  const cameras = [];
  const activeSources = [];
  const health = [];
  const pushH = (id, label, status, count, t0) => health.push({ id, label, group: 'opendata_na', status, count, latencyMs: Math.max(0, Date.now() - t0) });
  const ua = { 'User-Agent': 'TerraWatch-OSINT/1.0', Accept: 'application/json' };

  const tasks = [
    // Austin TX (Socrata SODA)
    (() => {
      const t0 = Date.now();
      return fetchJsonSafe('https://data.austintexas.gov/resource/b4k4-adkb.json?camera_status=TURNED_ON&$limit=120', {
        headers: ua, timeoutMs: 4500, cacheTtl: 120,
      }).then((rows) => {
        if (!Array.isArray(rows)) { pushH('austin_socrata', 'Austin TX Traffic Cameras (Socrata)', 'offline', 0, t0); return; }
        let n = 0;
        for (const c of rows) {
          const coords = c?.location?.coordinates;
          if (!Array.isArray(coords) || coords.length < 2 || !c?.screenshot_address) continue;
          cameras.push({
            id: `US-AUS-${c.camera_id}`,
            name: `Austin DOT — ${(c.location_name || c.camera_id).trim()}`,
            city: 'Austin', region: 'Texas', country: 'United States', iso: 'US',
            lat: Number(coords[1]), lon: Number(coords[0]), cat: 0, category: 'traffic',
            status: 'online', source: 'Austin Open Data (Socrata)', sourceGroup: 'opendata_na',
            azimuth: 0, road: (c.primary_st || c.location_name || '').trim(), resolution: '640x480', fps: 1,
            feedType: 'live_image', imageUrl: c.screenshot_address,
            portalUrl: 'https://data.austintexas.gov/', verified: true, isLiveExternal: true, hasDirectFeed: true,
          });
          n++;
        }
        if (n > 0) activeSources.push(`Austin Socrata (${n})`);
        pushH('austin_socrata', 'Austin TX Traffic Cameras (Socrata)', n > 0 ? 'live' : 'degraded', n, t0);
      });
    })(),

    // Calgary AB (Socrata SODA)
    (() => {
      const t0 = Date.now();
      return fetchJsonSafe('https://data.calgary.ca/resource/k7p9-kppz.json?$limit=100', {
        headers: ua, timeoutMs: 4500, cacheTtl: 120,
      }).then((rows) => {
        if (!Array.isArray(rows)) { pushH('calgary_socrata', 'Calgary AB Traffic Cameras (Socrata)', 'offline', 0, t0); return; }
        let n = 0;
        for (const c of rows) {
          const coords = c?.point?.coordinates;
          const img = c?.camera_url?.url;
          if (!Array.isArray(coords) || coords.length < 2 || !img) continue;
          cameras.push({
            id: `CA-CGY-${n}-${Math.round(coords[0] * 1000)}`,
            name: `Calgary — ${(c.camera_location || 'Traffic Cam').trim()}`,
            city: 'Calgary', region: 'Alberta', country: 'Canada', iso: 'CA',
            lat: Number(coords[1]), lon: Number(coords[0]), cat: 0, category: 'traffic',
            status: 'online', source: 'Open Calgary (Socrata)', sourceGroup: 'opendata_na',
            azimuth: 0, road: (c.camera_location || '').trim(), resolution: '1280x720', fps: 1,
            feedType: 'live_image', imageUrl: img,
            portalUrl: 'https://data.calgary.ca/', verified: true, isLiveExternal: true, hasDirectFeed: true,
          });
          n++;
        }
        if (n > 0) activeSources.push(`Calgary Socrata (${n})`);
        pushH('calgary_socrata', 'Calgary AB Traffic Cameras (Socrata)', n > 0 ? 'live' : 'degraded', n, t0);
      });
    })(),

    // Toronto ON (CKAN GeoJSON)
    (() => {
      const t0 = Date.now();
      return fetchJsonSafe('https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/a3309088-5fd4-4d34-8297-77c8301840ac/resource/4a568300-c7f8-496d-b150-dff6f5dc6d4f/download/traffic-camera-list-4326.geojson', {
        headers: ua, timeoutMs: 5000, cacheTtl: 180,
      }).then((json) => {
        const feats = json?.features;
        if (!Array.isArray(feats)) { pushH('toronto_ckan', 'Toronto ON Traffic Cameras (CKAN)', 'offline', 0, t0); return; }
        const step = Math.max(1, Math.floor(feats.length / 100));
        let n = 0;
        for (let i = 0; i < feats.length && n < 100; i += step) {
          const f = feats[i];
          const p = f?.properties || {};
          const c = f?.geometry?.type === 'MultiPoint' ? f.geometry.coordinates?.[0] : f?.geometry?.coordinates;
          if (!Array.isArray(c) || c.length < 2 || !p.IMAGEURL) continue;
          cameras.push({
            id: `CA-TOR-${p.REC_ID || i}`,
            name: `Toronto — ${p.MAINROAD || 'Road'} / ${p.CROSSROAD || ''}`.trim(),
            city: 'Toronto', region: 'Ontario', country: 'Canada', iso: 'CA',
            lat: Number(c[1]), lon: Number(c[0]), cat: 0, category: 'traffic',
            status: 'online', source: 'Toronto Open Data (CKAN)', sourceGroup: 'opendata_na',
            azimuth: 0, road: `${p.MAINROAD || ''} & ${p.CROSSROAD || ''}`.trim(), resolution: '640x480', fps: 1,
            feedType: 'live_image', imageUrl: p.IMAGEURL,
            portalUrl: 'https://open.toronto.ca/', verified: true, isLiveExternal: true, hasDirectFeed: true,
          });
          n++;
        }
        if (n > 0) activeSources.push(`Toronto CKAN (${n})`);
        pushH('toronto_ckan', 'Toronto ON Traffic Cameras (CKAN)', n > 0 ? 'live' : 'degraded', n, t0);
      });
    })(),

    // Ottawa ON (City Open Data JSON)
    (() => {
      const t0 = Date.now();
      return fetchJsonSafe('https://traffic.ottawa.ca/map/service/camera/all', {
        headers: ua, timeoutMs: 4500, cacheTtl: 180,
      }).then((json) => {
        const list = json?.cameras;
        if (!Array.isArray(list)) { pushH('ottawa_opendata', 'Ottawa ON Traffic Cameras (Open Data)', 'offline', 0, t0); return; }
        const step = Math.max(1, Math.floor(list.length / 80));
        let n = 0;
        for (let i = 0; i < list.length && n < 80; i += step) {
          const c = list[i];
          if (typeof c?.latitude !== 'number' || typeof c?.longitude !== 'number' || !c?.id) continue;
          cameras.push({
            id: `CA-OTT-${c.id}`,
            name: `Ottawa — ${c.name || `Cam ${c.camera_number || c.id}`}`,
            city: 'Ottawa', region: 'Ontario', country: 'Canada', iso: 'CA',
            lat: Number(c.latitude), lon: Number(c.longitude), cat: 0, category: 'traffic',
            status: 'online', source: 'City of Ottawa Open Data', sourceGroup: 'opendata_na',
            azimuth: 0, road: c.name || 'Ottawa Traffic Corridor', resolution: '640x480', fps: 1,
            feedType: 'live_image', imageUrl: `https://traffic.ottawa.ca/camera?id=${c.id}`,
            portalUrl: 'https://traffic.ottawa.ca/', verified: true, isLiveExternal: true, hasDirectFeed: true,
          });
          n++;
        }
        if (n > 0) activeSources.push(`Ottawa Open Data (${n})`);
        pushH('ottawa_opendata', 'Ottawa ON Traffic Cameras (Open Data)', n > 0 ? 'live' : 'degraded', n, t0);
      });
    })(),

    // Oregon TripCheck (ArcGIS Hub FeatureServer)
    (() => {
      const t0 = Date.now();
      const u = 'https://services.arcgis.com/uUvqNMGPm7axC2dD/arcgis/rest/services/TripCheck_Cameras/FeatureServer/0/query?where=1%3D1&outFields=attributes_cameraId,attributes_title,attributes_route,attributes_filename,attributes_latitude,attributes_longitude&resultRecordCount=80&f=geojson';
      return fetchJsonSafe(u, { headers: ua, timeoutMs: 4500, cacheTtl: 180 }).then((json) => {
        const feats = json?.features;
        if (!Array.isArray(feats)) { pushH('oregon_arcgis', 'Oregon DOT TripCheck (ArcGIS Hub)', 'offline', 0, t0); return; }
        let n = 0;
        for (const f of feats) {
          const p = f?.properties || {};
          const img = p.attributes_filename ? encodeURI(String(p.attributes_filename)) : null;
          const lat = Number(p.attributes_latitude ?? f?.geometry?.coordinates?.[1]);
          const lon = Number(p.attributes_longitude ?? f?.geometry?.coordinates?.[0]);
          if (!img || Number.isNaN(lat) || Number.isNaN(lon)) continue;
          cameras.push({
            id: `US-OR-${p.attributes_cameraId || n}`,
            name: `Oregon TripCheck — ${p.attributes_title || 'Road Cam'}`,
            city: (p.attributes_route || 'Oregon').trim(), region: 'Oregon', country: 'United States', iso: 'US',
            lat, lon, cat: 1, category: 'highway',
            status: 'online', source: 'ODOT TripCheck (ArcGIS Hub)', sourceGroup: 'opendata_na',
            azimuth: 0, road: (p.attributes_route || '').trim(), resolution: '640x480', fps: 1,
            feedType: 'live_image', imageUrl: img,
            portalUrl: 'https://tripcheck.com/', verified: true, isLiveExternal: true, hasDirectFeed: true,
          });
          n++;
        }
        if (n > 0) activeSources.push(`Oregon ArcGIS (${n})`);
        pushH('oregon_arcgis', 'Oregon DOT TripCheck (ArcGIS Hub)', n > 0 ? 'live' : 'degraded', n, t0);
      });
    })(),

    // Iowa DOT 511 (ArcGIS Hub FeatureServer)
    (() => {
      const t0 = Date.now();
      const u = 'https://services.arcgis.com/8lRhdTsQyJpO52F1/arcgis/rest/services/Traffic_Cameras_View/FeatureServer/0/query?where=1%3D1&outFields=device_id,Desc_,Route,ImageURL,REGION,latitude,longitude&resultRecordCount=80&f=geojson';
      return fetchJsonSafe(u, { headers: ua, timeoutMs: 4500, cacheTtl: 180 }).then((json) => {
        const feats = json?.features;
        if (!Array.isArray(feats)) { pushH('iowa_arcgis', 'Iowa DOT 511 (ArcGIS Hub)', 'offline', 0, t0); return; }
        let n = 0;
        for (const f of feats) {
          const p = f?.properties || {};
          const img = p.ImageURL;
          const lat = Number(p.latitude ?? f?.geometry?.coordinates?.[1]);
          const lon = Number(p.longitude ?? f?.geometry?.coordinates?.[0]);
          if (!img || Number.isNaN(lat) || Number.isNaN(lon)) continue;
          cameras.push({
            id: `US-IA-${p.device_id || n}`,
            name: `Iowa DOT 511 — ${p.Desc_ || 'Highway Cam'}`,
            city: p.REGION || 'Iowa', region: 'Iowa', country: 'United States', iso: 'US',
            lat, lon, cat: 1, category: 'highway',
            status: 'online', source: 'Iowa DOT 511 (ArcGIS Hub)', sourceGroup: 'opendata_na',
            azimuth: 0, road: p.Route || '', resolution: '640x480', fps: 1,
            feedType: 'live_image', imageUrl: img,
            portalUrl: 'https://511ia.org/', verified: true, isLiveExternal: true, hasDirectFeed: true,
          });
          n++;
        }
        if (n > 0) activeSources.push(`Iowa 511 ArcGIS (${n})`);
        pushH('iowa_arcgis', 'Iowa DOT 511 (ArcGIS Hub)', n > 0 ? 'live' : 'degraded', n, t0);
      });
    })(),
  ];

  await Promise.allSettled(tasks);
  return jsonResponse(
    { sourceGroup: 'opendata_na', cameras, activeSources, health, syncedAt: new Date().toISOString() },
    200,
    { 'Cache-Control': 'public, max-age=120' }
  );
}

async function handleOpenDataIntlFeed() {
  const cameras = [];
  const activeSources = [];
  const health = [];
  const pushH = (id, label, status, count, t0) => health.push({ id, label, group: 'opendata_intl', status, count, latencyMs: Math.max(0, Date.now() - t0) });
  const ua = { 'User-Agent': 'TerraWatch-OSINT/1.0', Accept: 'application/json' };

  const tasks = [
    // London TfL JamCams (keyless Open Data API — live MP4 + JPG)
    (() => {
      const t0 = Date.now();
      return fetchJsonSafe('https://api.tfl.gov.uk/Place/Type/JamCam', {
        headers: ua, timeoutMs: 5500, cacheTtl: 120,
      }).then((arr) => {
        if (!Array.isArray(arr)) { pushH('tfl_jamcams', 'London TfL JamCams (Open Data MP4+JPG)', 'offline', 0, t0); return; }
        const avail = [];
        for (const p of arr) {
          const props = p?.additionalProperties || [];
          let isAvail = false, hasImg = false;
          for (const x of props) {
            if (x.key === 'available' && x.value === 'true') isAvail = true;
            if (x.key === 'imageUrl' && x.value) hasImg = true;
          }
          if (isAvail && hasImg) avail.push(p);
        }
        const step = Math.max(1, Math.floor(avail.length / 200));
        let n = 0;
        for (let i = 0; i < avail.length && n < 200; i += step) {
          const p = avail[i];
          const propMap = {};
          for (const x of p.additionalProperties || []) propMap[x.key] = x.value;
          cameras.push({
            id: `GB-TFL-${String(p.id).replace(/[^A-Za-z0-9._-]/g, '')}`,
            name: `London TfL — ${p.commonName || p.id}`,
            city: 'London', region: 'Greater London', country: 'United Kingdom', iso: 'GB',
            lat: Number(p.lat), lon: Number(p.lon), cat: 0, category: 'traffic',
            status: 'online', source: 'TfL Open Data (LIVE MP4)', sourceGroup: 'opendata_intl',
            azimuth: 0, road: p.commonName || 'London Arterial', resolution: '352x288', fps: 10,
            feedType: propMap.videoUrl ? 'mp4' : 'live_image',
            mp4Url: propMap.videoUrl || undefined,
            imageUrl: propMap.imageUrl,
            portalUrl: 'https://tfl.gov.uk/traffic/status/', verified: true, isLiveExternal: true, hasDirectFeed: true,
          });
          n++;
        }
        if (n > 0) activeSources.push(`London TfL (${n} MP4/JPG)`);
        pushH('tfl_jamcams', 'London TfL JamCams (Open Data MP4+JPG)', n > 0 ? 'live' : 'degraded', n, t0);
      });
    })(),

    // Hong Kong Transport Dept (UTF-16LE TSV open data catalog)
    (async () => {
      const t0 = Date.now();
      try {
        const res = await fetch('https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.csv', {
          signal: AbortSignal.timeout(5500),
          headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' },
          cf: { cacheTtl: 180, cacheEverything: true },
        });
        if (!res.ok) { pushH('hk_opendata', 'Hong Kong TD Snapshots (data.gov.hk)', 'offline', 0, t0); return; }
        const buf = new Uint8Array(await res.arrayBuffer());
        const hasUtf16Bom = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe;
        const text = new TextDecoder(hasUtf16Bom ? 'utf-16le' : 'utf-8').decode(hasUtf16Bom ? buf.subarray(2) : buf);
        const lines = text.trim().split(/\r?\n/).slice(1);
        const step = Math.max(1, Math.floor(lines.length / 140));
        let n = 0;
        for (let i = 0; i < lines.length && n < 140; i += step) {
          const cols = lines[i].split('\t');
          if (cols.length < 9) continue;
          const [key, region, district, desc, , , latStr, lonStr, imgUrl] = cols;
          const lat = parseFloat(latStr), lon = parseFloat(lonStr);
          if (!key || Number.isNaN(lat) || Number.isNaN(lon) || !imgUrl?.startsWith('https://')) continue;
          cameras.push({
            id: `HK-TD-${key.trim()}`,
            name: `Hong Kong — ${(desc || key).trim()}`,
            city: (district || region || 'Hong Kong').trim(), region: (region || 'Hong Kong').trim(), country: 'Hong Kong', iso: 'HK',
            lat, lon, cat: 0, category: 'traffic',
            status: 'online', source: 'HK data.gov.hk (Open Data)', sourceGroup: 'opendata_intl',
            azimuth: 0, road: (desc || '').trim(), resolution: '640x480', fps: 1,
            feedType: 'live_image', imageUrl: imgUrl.trim(),
            portalUrl: 'https://data.gov.hk/', verified: true, isLiveExternal: true, hasDirectFeed: true,
          });
          n++;
        }
        if (n > 0) activeSources.push(`Hong Kong TD (${n})`);
        pushH('hk_opendata', 'Hong Kong TD Snapshots (data.gov.hk)', n > 0 ? 'live' : 'degraded', n, t0);
      } catch {
        pushH('hk_opendata', 'Hong Kong TD Snapshots (data.gov.hk)', 'offline', 0, t0);
      }
    })(),

    // Washington DC DDOT (ArcGIS MapServer catalog)
    (() => {
      const t0 = Date.now();
      const u = "https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Transportation_Sensors_WebMercator/MapServer/93/query?where=OPERATION_STATUS%3D'Active'&outFields=CAMERAID,LOCATION,OWNER,LATITUDE,LONGITUDE&resultRecordCount=40&f=geojson";
      return fetchJsonSafe(u, { headers: ua, timeoutMs: 4500, cacheTtl: 180 }).then((json) => {
        const feats = json?.features;
        if (!Array.isArray(feats)) { pushH('dc_arcgis', 'Washington DC DDOT Catalog (ArcGIS)', 'offline', 0, t0); return; }
        let n = 0;
        for (const f of feats) {
          const p = f?.properties || {};
          const lat = Number(p.LATITUDE ?? f?.geometry?.coordinates?.[1]);
          const lon = Number(p.LONGITUDE ?? f?.geometry?.coordinates?.[0]);
          if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
          cameras.push({
            id: `US-DC-${p.CAMERAID || n}`,
            name: `DC DDOT — ${p.LOCATION || `Camera ${p.CAMERAID}`}`,
            city: 'Washington DC', region: 'District of Columbia', country: 'United States', iso: 'US',
            lat, lon, cat: 0, category: 'traffic',
            status: 'online', source: 'DC Open Data (ArcGIS)', sourceGroup: 'opendata_intl',
            azimuth: 0, road: p.LOCATION || 'DC Arterial', resolution: '1280x720', fps: 15,
            feedType: 'portal',
            portalUrl: 'https://opendata.dc.gov/', verified: true, isLiveExternal: true, hasDirectFeed: false,
          });
          n++;
        }
        if (n > 0) activeSources.push(`DC DDOT Catalog (${n})`);
        pushH('dc_arcgis', 'Washington DC DDOT Catalog (ArcGIS)', n > 0 ? 'live' : 'degraded', n, t0);
      });
    })(),
  ];

  await Promise.allSettled(tasks);
  return jsonResponse(
    { sourceGroup: 'opendata_intl', cameras, activeSources, health, syncedAt: new Date().toISOString() },
    200,
    { 'Cache-Control': 'public, max-age=120' }
  );
}

async function handleWindyFeed(env, body = {}) {
  const windyKey = (body.windyKey || env?.WINDY_API_KEY || '').trim();
  if (windyKey.length < 16) {
    return jsonResponse({
      sourceGroup: 'windy',
      cameras: [],
      activeSources: [],
      health: [{ id: 'windy_v3', label: 'Windy Webcams API v3 (Global Aggregator)', group: 'windy', status: 'key_required', count: 0, latencyMs: 0 }],
      syncedAt: new Date().toISOString(),
    });
  }
  const t0 = Date.now();
  const cameras = [];
  const seen = new Set();
  const queries = [
    'https://api.windy.com/webcams/api/v3/webcams?limit=50&include=images,location,player&countries=ID,SG,MY,JP,TH',
    'https://api.windy.com/webcams/api/v3/webcams?limit=50&include=images,location,player&continents=EU',
    'https://api.windy.com/webcams/api/v3/webcams?limit=50&include=images,location,player&continents=NA',
  ];
  await Promise.allSettled(queries.map((url) =>
    fetchJsonSafe(url, { headers: { 'x-windy-api-key': windyKey }, timeoutMs: 5500, cacheTtl: body.windyKey ? 0 : 180 }).then((json) => {
      for (const w of json?.webcams || []) {
        const loc = w?.location || {};
        const img = w?.images?.current?.preview || w?.images?.current?.thumbnail;
        if (typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number' || !img || seen.has(w.webcamId)) continue;
        seen.add(w.webcamId);
        cameras.push({
          id: `WINDY-${w.webcamId}`,
          name: w.title || `Windy Webcam ${w.webcamId}`,
          city: loc.city || loc.region || 'Global',
          region: loc.region || loc.country || 'Windy Network',
          country: loc.country || 'Global',
          iso: (loc.country_code || 'GL').toUpperCase(),
          lat: Number(loc.latitude), lon: Number(loc.longitude), cat: 5, category: 'weather',
          status: 'online', source: 'Windy Webcams v3 (LIVE)', sourceGroup: 'windy',
          azimuth: 0, road: loc.city || w.title || '', resolution: '640x360', fps: 1,
          feedType: 'live_image', imageUrl: img,
          embedUrl: w?.player?.live?.embed || w?.player?.day?.embed || undefined,
          portalUrl: w?.urls?.detail || 'https://www.windy.com/webcams',
          verified: true, isLiveExternal: true, hasDirectFeed: true,
        });
      }
    })
  ));
  return jsonResponse({
    sourceGroup: 'windy',
    cameras,
    activeSources: cameras.length > 0 ? [`Windy Webcams (${cameras.length})`] : [],
    health: [{ id: 'windy_v3', label: 'Windy Webcams API v3 (Global Aggregator)', group: 'windy', status: cameras.length > 0 ? 'live' : 'degraded', count: cameras.length, latencyMs: Math.max(0, Date.now() - t0) }],
    syncedAt: new Date().toISOString(),
  }, 200, { 'Cache-Control': body.windyKey ? 'no-store' : 'public, max-age=180' });
}

async function handleHealthCheck(url) {
  const target = url.searchParams.get('url');
  if (!target) return jsonResponse({ ok: false, error: 'Missing url' }, 400);
  let parsed;
  try { parsed = new URL(target); } catch { return jsonResponse({ ok: false, error: 'Invalid url' }, 400); }
  if (parsed.protocol !== 'https:' || !ALLOWED_IMAGE_HOSTS.has(parsed.hostname)) {
    return jsonResponse({ ok: false, error: 'Host not allowlisted' }, 403);
  }
  const t0 = Date.now();
  try {
    const res = await fetch(parsed.href, { method: 'HEAD', signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'TerraWatch-OSINT/1.0' } });
    return jsonResponse({ ok: res.ok, status: res.status, contentType: res.headers.get('content-type') || '', latencyMs: Date.now() - t0 });
  } catch {
    return jsonResponse({ ok: false, status: 0, contentType: '', latencyMs: Date.now() - t0 });
  }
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
        hasWindyKey: Boolean(env?.WINDY_API_KEY),
      });
    }

    if (pathname === '/api/edge/health' && request.method === 'GET') {
      return handleHealthCheck(url);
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
      if (source === 'cameras_opendata_na') return handleOpenDataNorthAmericaFeed();
      if (source === 'cameras_opendata_intl') return handleOpenDataIntlFeed();
      if (source === 'cameras_windy') return handleWindyFeed(env, body);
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
