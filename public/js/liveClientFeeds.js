/**
 * TerraWatch Browser-Side Direct Live Feed Hydration
 * --------------------------------------------------
 * Fetches CORS-open public APIs directly from the user's browser so genuine live
 * CCTV snapshots, earthquakes, and NASA EONET natural events load immediately
 * even if the local Node.js backend runs in a network-restricted environment.
 */

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export async function fetchBrowserLiveFeeds({ needUsgs = false, needEonet = false } = {}) {
  const cameras = [];
  const activeSources = [];
  let usgsEvents = [];
  let eonetEvents = [];

  const tasks = [
    // 1. Singapore LTA Traffic Cameras (right across Batam / Selat Singapura)
    fetchWithTimeout('https://api.data.gov.sg/v1/transport/traffic-images').then((json) => {
      const list = (json?.items?.[0]?.cameras || []).slice(0, 85);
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
          categoryLabel: 'Highway & Toll Corridor',
          status: 'online',
          source: 'Singapore LTA (LIVE)',
          azimuth: 0,
          road: 'Singapore Expressway EMAS',
          resolution: `${c.image_metadata?.width || 1920}x${c.image_metadata?.height || 1080}`,
          fps: 1,
          feedType: 'live_image',
          imageUrl: c.image,
          directImage: true,
          portalUrl: 'https://data.gov.sg/',
          timestamp: c.timestamp,
          verified: true,
          hasDirectFeed: true,
          isLiveExternal: true,
        });
      }
      if (list.length > 0) activeSources.push(`Singapore LTA (${list.length})`);
    }),

    // 2. Finland Digitraffic Weathercams
    fetchWithTimeout('https://tie.digitraffic.fi/api/weathercam/v1/stations', {
      headers: { Accept: 'application/json' },
    }).then((json) => {
      const feats = (json?.features || []).slice(0, 60);
      for (const f of feats) {
        const [lon, lat] = f?.geometry?.coordinates || [];
        const p = f?.properties || {};
        if (typeof lat !== 'number' || typeof lon !== 'number' || !p.id) continue;
        cameras.push({
          id: `FI-LIVE-${p.id}`,
          name: p.names?.en || p.names?.fi || p.name || `Fintraffic Cam ${p.id}`,
          city: p.municipality || 'Finland',
          region: p.province || 'Nordic Corridor',
          country: 'Finland',
          iso: 'FI',
          lat,
          lon,
          cat: 5,
          category: 'weather',
          categoryLabel: 'Weather & Volcano',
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
          hasDirectFeed: true,
          isLiveExternal: true,
        });
      }
      if (feats.length > 0) activeSources.push(`Finland Digitraffic (${feats.length})`);
    }),
  ];

  // 3. Optional browser-side USGS Earthquakes hydration
  if (needUsgs) {
    tasks.push(
      fetchWithTimeout('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson').then((json) => {
        const feats = (json?.features || []).slice(0, 60);
        usgsEvents = feats
          .filter((f) => f.geometry?.coordinates?.length >= 2)
          .map((f) => {
            const [lon, lat, depth] = f.geometry.coordinates;
            const p = f.properties || {};
            const mag = Number(p.mag || 0);
            const severity = mag >= 6.0 ? 'critical' : mag >= 5.0 ? 'high' : mag >= 4.0 ? 'elevated' : 'info';
            return {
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
            };
          });
        if (usgsEvents.length > 0) activeSources.push(`USGS Live (${usgsEvents.length})`);
      })
    );
  }

  // 4. Optional browser-side NASA EONET v3 hydration
  if (needEonet) {
    tasks.push(
      fetchWithTimeout('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=40').then((json) => {
        const events = json?.events || [];
        for (const ev of events) {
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
          eonetEvents.push({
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
        }
        if (eonetEvents.length > 0) activeSources.push(`NASA EONET (${eonetEvents.length})`);
      })
    );
  }

  await Promise.allSettled(tasks);
  return { cameras, usgsEvents, eonetEvents, activeSources };
}
