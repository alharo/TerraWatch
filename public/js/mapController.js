/**
 * TerraWatch Interactive MapLibre GL v5 Controller
 * ------------------------------------------------
 * Renders:
 * - Dual-layer basemap: instant local vector landmass + graticules underneath
 *   live CartoDB Dark Matter / ESRI World Imagery Satellite / CartoDB Positron
 * - Native 3D Globe & Mercator projection switcher
 * - Dynamic 2x-DPI GPU Canvas Sprites (ZERO external glyph/sprite dependency!)
 *   for 215,420+ CCTV clusters & nodes, rotated ADS-B aircraft, rotated AIS ships
 *   (with crimson sanctioned rings, amber dashed AIS-dark ghost rings, magenta spoofing),
 *   satellite FIRMS thermal hotspots, global OSINT events, flight trails, LKP dark-ship
 *   drift vectors, and 100 km Tactical Proximity Sweep circle.
 */

import { t, fmtNum, tEventCat } from './i18n.js';

const TILE_TEMPLATES = {
  darkBase: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
  darkRef: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}'],
  satBase: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
  satRef: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
  lightBase: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}'],
};

const EMPTY_FC = { type: 'FeatureCollection', features: [] };

function makeCanvasSprite(size, drawFn) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  drawFn(ctx, size);
  const img = ctx.getImageData(0, 0, size, size);
  return { width: size, height: size, data: img.data };
}

function createStaticSprites() {
  const sprites = {};

  // Rotatable Aircraft Icon (pointing North = 0 deg)
  const makePlane = (fill, stroke, halo = null) => makeCanvasSprite(44, (ctx) => {
    ctx.translate(22, 22);
    if (halo) {
      ctx.beginPath();
      ctx.arc(0, 0, 17, 0, Math.PI * 2);
      ctx.strokeStyle = halo;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(2.4, -5);
    ctx.lineTo(12, 1);
    ctx.lineTo(12, 4.2);
    ctx.lineTo(2.4, 1.5);
    ctx.lineTo(2, 8.5);
    ctx.lineTo(5.8, 11.5);
    ctx.lineTo(5.8, 13.5);
    ctx.lineTo(0, 11.5);
    ctx.lineTo(-5.8, 13.5);
    ctx.lineTo(-5.8, 11.5);
    ctx.lineTo(-2, 8.5);
    ctx.lineTo(-2.4, 1.5);
    ctx.lineTo(-12, 4.2);
    ctx.lineTo(-12, 1);
    ctx.lineTo(-2.4, -5);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  });

  sprites['plane-commercial'] = makePlane('#4f9cf9', '#091017');
  sprites['plane-cargo'] = makePlane('#60d3f5', '#091017');
  sprites['plane-military'] = makePlane('#b388ff', '#091017', 'rgba(179,136,255,0.55)');
  sprites['plane-emergency'] = makePlane('#ff4757', '#ffffff', 'rgba(255,71,87,0.85)');

  // Rotatable Maritime Vessel Icons (pointing North = 0 deg)
  const makeShip = (fill, stroke, ringColor = null, dashed = false) => makeCanvasSprite(44, (ctx) => {
    ctx.translate(22, 22);
    if (ringColor) {
      ctx.save();
      ctx.beginPath();
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.arc(0, 0, 16, 0, Math.PI * 2);
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(6.2, 2);
    ctx.lineTo(4.6, 10.5);
    ctx.lineTo(-4.6, 10.5);
    ctx.lineTo(-6.2, 2);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });

  sprites['ship-normal'] = makeShip('#22c58b', '#071411');
  sprites['ship-sanctioned'] = makeShip('#ff3b5c', '#ffffff', 'rgba(255, 59, 92, 0.92)', false);
  sprites['ship-dark'] = makeShip('rgba(245, 158, 11, 0.35)', '#f59e0b', '#f59e0b', true);
  sprites['ship-spoof'] = makeShip('#e879f9', '#091017', 'rgba(232, 121, 249, 0.9)', true);

  // Camera Node Sprites
  sprites['cam-node'] = makeCanvasSprite(28, (ctx) => {
    ctx.translate(14, 14);
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#22c7e5';
    ctx.fill();
    ctx.strokeStyle = '#07121b';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#07121b';
    ctx.fill();
  });

  sprites['cam-live'] = makeCanvasSprite(34, (ctx) => {
    ctx.translate(17, 17);
    ctx.beginPath();
    ctx.arc(0, 0, 12.5, 0, Math.PI * 2);
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#22c7e5';
    ctx.fill();
    ctx.strokeStyle = '#07121b';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  });

  // Global Event Diamond Sprites
  const makeEventDiamond = (fill, ring) => makeCanvasSprite(44, (ctx) => {
    ctx.translate(22, 22);
    ctx.beginPath();
    ctx.arc(0, 0, 16, 0, Math.PI * 2);
    ctx.fillStyle = ring;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(10, 0);
    ctx.lineTo(0, 10);
    ctx.lineTo(-10, 0);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = '#091017';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  });

  sprites['evt-critical'] = makeEventDiamond('#ff3b5c', 'rgba(255, 59, 92, 0.25)');
  sprites['evt-high'] = makeEventDiamond('#f97316', 'rgba(249, 115, 22, 0.24)');
  sprites['evt-elevated'] = makeEventDiamond('#f59e0b', 'rgba(245, 158, 11, 0.22)');
  sprites['evt-info'] = makeEventDiamond('#38bdf8', 'rgba(56, 189, 248, 0.22)');

  return sprites;
}

function makeCirclePolygon(lon, lat, radiusKm, steps = 64) {
  const coords = [];
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.max(0.15, Math.cos((lat * Math.PI) / 180)));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    coords.push([lon + Math.cos(a) * dLon, lat + Math.sin(a) * dLat]);
  }
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [coords] },
      properties: { radiusKm }
    }]
  };
}

export class MapController {
  constructor(containerId, callbacks = {}) {
    this.containerId = containerId;
    this.callbacks = callbacks;
    this.map = null;
    this.basemapData = null;
    this.currentBasemap = 'dark';
    this.isGlobe = false;
    this.camHeatmapMode = false;
    this.registeredClusterSprites = new Set();
    this.popup = null;
    this.layerVisibility = {
      cameras: true,
      flights: true,
      vessels: true,
      fires: true,
      events: true,
    };
    this.lastData = {
      cameras: EMPTY_FC,
      flights: EMPTY_FC,
      vessels: EMPTY_FC,
      darkVectors: EMPTY_FC,
      fires: EMPTY_FC,
      events: EMPTY_FC,
    };
  }

  async init(basemapGeoJson) {
    this.basemapData = basemapGeoJson;
    const style = this._buildStyle('dark');

    this.map = new window.maplibregl.Map({
      container: this.containerId,
      style,
      center: [115.5, -2.1], // Leads cleanly on Indonesia & Indo-Pacific
      zoom: 4.3,
      minZoom: 1.3,
      maxZoom: 18,
      attributionControl: false,
    });
    this.map.addControl(new window.maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    this.popup = new window.maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
    });

    await new Promise((resolve) => {
      this.map.once('load', () => {
        this._installSprites();
        this._installDataLayers();
        this._bindMapEvents();
        resolve();
      });
    });
  }

  _buildStyle() {
    return {
      version: 8,
      sources: {
        'local-graticule': { type: 'geojson', data: this.basemapData.graticule },
        'local-landmass': { type: 'geojson', data: this.basemapData.landmass },
        'raster-dark-base': {
          type: 'raster',
          tiles: TILE_TEMPLATES.darkBase,
          tileSize: 256,
          maxzoom: 16,
          attribution: '© Esri · HERE · Garmin · OpenStreetMap',
        },
        'raster-dark-ref': {
          type: 'raster',
          tiles: TILE_TEMPLATES.darkRef,
          tileSize: 256,
          maxzoom: 16,
        },
        'raster-sat-base': {
          type: 'raster',
          tiles: TILE_TEMPLATES.satBase,
          tileSize: 256,
          maxzoom: 18,
          attribution: '© Esri World Imagery',
        },
        'raster-sat-ref': {
          type: 'raster',
          tiles: TILE_TEMPLATES.satRef,
          tileSize: 256,
          maxzoom: 18,
        },
        'raster-light-base': {
          type: 'raster',
          tiles: TILE_TEMPLATES.lightBase,
          tileSize: 256,
          maxzoom: 18,
          attribution: '© Esri World Topographic Map',
        },
      },
      layers: [
        {
          id: 'bg-ocean',
          type: 'background',
          paint: { 'background-color': '#091119' }
        },
        {
          id: 'fallback-graticule',
          type: 'line',
          source: 'local-graticule',
          paint: { 'line-color': 'rgba(56, 189, 248, 0.08)', 'line-width': 1 }
        },
        {
          id: 'fallback-land-fill',
          type: 'fill',
          source: 'local-landmass',
          paint: { 'fill-color': '#13202c' }
        },
        {
          id: 'fallback-land-line',
          type: 'line',
          source: 'local-landmass',
          paint: { 'line-color': '#263a4f', 'line-width': 1 }
        },
        {
          id: 'basemap-dark-base',
          type: 'raster',
          source: 'raster-dark-base',
          layout: { visibility: 'visible' },
          paint: { 'raster-opacity': 0.94, 'raster-brightness-max': 0.92, 'raster-contrast': 0.08 }
        },
        {
          id: 'basemap-dark-ref',
          type: 'raster',
          source: 'raster-dark-ref',
          layout: { visibility: 'visible' },
          paint: { 'raster-opacity': 0.85 }
        },
        {
          id: 'basemap-sat-base',
          type: 'raster',
          source: 'raster-sat-base',
          layout: { visibility: 'none' },
          paint: { 'raster-opacity': 0.92, 'raster-saturation': -0.1 }
        },
        {
          id: 'basemap-sat-ref',
          type: 'raster',
          source: 'raster-sat-ref',
          layout: { visibility: 'none' },
          paint: { 'raster-opacity': 0.8 }
        },
        {
          id: 'basemap-light-base',
          type: 'raster',
          source: 'raster-light-base',
          layout: { visibility: 'none' },
          paint: { 'raster-opacity': 0.96 }
        }
      ]
    };
  }

  _installSprites() {
    this.registeredClusterSprites.clear();
    const sprites = createStaticSprites();
    for (const [id, img] of Object.entries(sprites)) {
      if (!this.map.hasImage(id)) {
        this.map.addImage(id, img, { pixelRatio: 2 });
      }
    }
  }

  _ensureClusterSprite(abbr, count, hasVerified) {
    const key = `cl-${abbr}-${hasVerified ? 'v' : 'n'}`;
    if (this.registeredClusterSprites.has(key) && this.map.hasImage(key)) return key;

    const size = count >= 10000 ? 78 : count >= 1000 ? 68 : count >= 100 ? 58 : 48;
    const sprite = makeCanvasSprite(size, (ctx, s) => {
      const c = s / 2;
      const r = c - 4;
      // Outer subtle ring
      ctx.beginPath();
      ctx.arc(c, c, r, 0, Math.PI * 2);
      ctx.fillStyle = hasVerified ? 'rgba(34, 199, 229, 0.22)' : 'rgba(14, 116, 144, 0.24)';
      ctx.fill();
      // Main disc
      ctx.beginPath();
      ctx.arc(c, c, r - 4, 0, Math.PI * 2);
      ctx.fillStyle = count >= 10000 ? '#0c2939' : count >= 1000 ? '#0f2433' : '#12202d';
      ctx.fill();
      ctx.strokeStyle = hasVerified ? '#22c7e5' : '#38bdf8';
      ctx.lineWidth = count >= 1000 ? 2.6 : 2;
      ctx.stroke();

      // Crisp tabular count text
      ctx.fillStyle = '#ebf1f6';
      ctx.font = `700 ${count >= 10000 ? 19 : 17}px "SF Mono", ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(abbr, c, c + 0.5);
    });

    if (!this.map.hasImage(key)) {
      this.map.addImage(key, sprite, { pixelRatio: 2 });
    }
    this.registeredClusterSprites.add(key);
    return key;
  }

  _installDataLayers() {
    const m = this.map;

    // 1. Sources
    m.addSource('src-proximity', { type: 'geojson', data: EMPTY_FC });
    m.addSource('src-flight-trail', { type: 'geojson', data: EMPTY_FC });
    m.addSource('src-dark-vectors', { type: 'geojson', data: this.lastData.darkVectors });
    m.addSource('src-fires', { type: 'geojson', data: this.lastData.fires });
    m.addSource('src-cameras', { type: 'geojson', data: this.lastData.cameras });
    m.addSource('src-vessels', { type: 'geojson', data: this.lastData.vessels });
    m.addSource('src-flights', { type: 'geojson', data: this.lastData.flights });
    m.addSource('src-events', { type: 'geojson', data: this.lastData.events });

    // 2. Proximity Sweep Overlay (bottom of operational overlays)
    m.addLayer({
      id: 'layer-proximity-fill',
      type: 'fill',
      source: 'src-proximity',
      paint: { 'fill-color': '#22c7e5', 'fill-opacity': 0.1 }
    });
    m.addLayer({
      id: 'layer-proximity-line',
      type: 'line',
      source: 'src-proximity',
      paint: { 'line-color': '#22c7e5', 'line-width': 1.8, 'line-dasharray': [4, 3] }
    });

    // 3. Satellite Fire Hotspots (Thermal Heatmap + Crisp Point Cores)
    m.addLayer({
      id: 'layer-fires-heat',
      type: 'heatmap',
      source: 'src-fires',
      maxzoom: 11,
      paint: {
        'heatmap-weight': ['interpolate', ['linear'], ['get', 'frp'], 0, 0.25, 180, 1],
        'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 1, 0.65, 8, 1.4],
        'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 1, 9, 8, 22],
        'heatmap-opacity': 0.72,
        'heatmap-color': [
          'interpolate', ['linear'], ['heatmap-density'],
          0, 'rgba(255, 90, 38, 0)',
          0.25, 'rgba(255, 159, 28, 0.45)',
          0.55, 'rgba(255, 90, 38, 0.75)',
          0.85, 'rgba(255, 59, 92, 0.9)',
          1, 'rgba(255, 241, 198, 0.96)'
        ]
      }
    });
    m.addLayer({
      id: 'layer-fires-points',
      type: 'circle',
      source: 'src-fires',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['get', 'frp'], 10, 3.2, 160, 7.5],
        'circle-color': [
          'case',
          ['==', ['get', 'confidence'], 'high'], '#ff5a26',
          ['==', ['get', 'confidence'], 'nominal'], '#ff9f1c',
          '#fbbf24'
        ],
        'circle-stroke-color': '#1a0c08',
        'circle-stroke-width': 1,
        'circle-opacity': 0.92,
      }
    });

    // 4. Camera Heatmap (optional toggle) + Camera Clusters + Individual Camera Nodes
    m.addLayer({
      id: 'layer-cameras-heat',
      type: 'heatmap',
      source: 'src-cameras',
      layout: { visibility: this.camHeatmapMode ? 'visible' : 'none' },
      paint: {
        'heatmap-weight': ['coalesce', ['get', 'point_count'], 1],
        'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 1, 20, 10, 30],
        'heatmap-opacity': 0.75,
        'heatmap-color': [
          'interpolate', ['linear'], ['heatmap-density'],
          0, 'rgba(34,199,229,0)',
          0.3, 'rgba(34,199,229,0.45)',
          0.7, 'rgba(56,189,248,0.8)',
          1, 'rgba(224,242,254,0.95)'
        ]
      }
    });
    m.addLayer({
      id: 'layer-cameras-clusters',
      type: 'symbol',
      source: 'src-cameras',
      filter: ['==', ['get', 'cluster'], true],
      layout: {
        'icon-image': ['get', 'spriteId'],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      }
    });
    m.addLayer({
      id: 'layer-cameras-points',
      type: 'symbol',
      source: 'src-cameras',
      filter: ['!=', ['get', 'cluster'], true],
      layout: {
        'icon-image': ['case', ['==', ['get', 'liveImage'], true], 'cam-live', ['==', ['get', 'verified'], true], 'cam-live', 'cam-node'],
        'icon-allow-overlap': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.75, 12, 1.05],
      }
    });

    // 5. AIS Dark-Ship LKP -> Current Position Dashed Drift Vectors
    m.addLayer({
      id: 'layer-dark-vectors',
      type: 'line',
      source: 'src-dark-vectors',
      paint: {
        'line-color': ['case', ['==', ['get', 'sanctioned'], true], '#ff3b5c', '#f59e0b'],
        'line-width': 1.7,
        'line-dasharray': [3, 3],
        'line-opacity': 0.85,
      }
    });

    // 6. Selected Flight Trail
    m.addLayer({
      id: 'layer-flight-trail',
      type: 'line',
      source: 'src-flight-trail',
      paint: {
        'line-color': '#4f9cf9',
        'line-width': 2.2,
        'line-dasharray': [2, 2],
        'line-opacity': 0.9,
      }
    });

    // 7. Maritime Vessels (Normal, Sanctioned, AIS-Dark, Spoofing)
    m.addLayer({
      id: 'layer-vessels',
      type: 'symbol',
      source: 'src-vessels',
      layout: {
        'icon-image': ['get', 'spriteId'],
        'icon-rotate': ['get', 'course'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.62, 6, 0.9, 12, 1.1],
      }
    });

    // 8. Real-Time Aviation (ADS-B)
    m.addLayer({
      id: 'layer-flights',
      type: 'symbol',
      source: 'src-flights',
      layout: {
        'icon-image': ['get', 'spriteId'],
        'icon-rotate': ['get', 'heading'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.58, 6, 0.85, 12, 1.05],
      }
    });

    // 9. Global OSINT Events
    m.addLayer({
      id: 'layer-events',
      type: 'symbol',
      source: 'src-events',
      layout: {
        'icon-image': ['get', 'spriteId'],
        'icon-allow-overlap': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.85, 8, 1.1],
      }
    });

    this._applyLayerVisibilities();
  }

  _bindMapEvents() {
    const m = this.map;

    m.on('mousemove', (e) => {
      if (this.callbacks.onMouseMove) {
        this.callbacks.onMouseMove(e.lngLat.lat, e.lngLat.lng, m.getZoom());
      }
    });

    m.on('move', () => {
      if (this.callbacks.onCameraMove) {
        const c = m.getCenter();
        this.callbacks.onCameraMove(c.lat, c.lng, m.getZoom());
      }
    });

    m.on('moveend', () => {
      if (this.callbacks.onCameraMove) {
        const c = m.getCenter();
        this.callbacks.onCameraMove(c.lat, c.lng, m.getZoom());
      }
      if (this.callbacks.onViewportChange) {
        const b = m.getBounds();
        this.callbacks.onViewportChange({
          west: b.getWest(),
          south: b.getSouth(),
          east: b.getEast(),
          north: b.getNorth(),
          zoom: m.getZoom(),
        });
      }
    });

    // Click handling with Sweep Mode override + priority hit testing
    m.on('click', (e) => {
      if (this.callbacks.isSweepMode && this.callbacks.isSweepMode()) {
        this.callbacks.onSweepPoint?.(e.lngLat.lat, e.lngLat.lng);
        return;
      }

      const clickableLayers = [
        'layer-events',
        'layer-flights',
        'layer-vessels',
        'layer-cameras-points',
        'layer-cameras-clusters',
        'layer-fires-points',
      ].filter((id) => m.getLayer(id));

      const features = m.queryRenderedFeatures(e.point, { layers: clickableLayers });
      if (!features.length) return;

      const f = features[0];
      const layerId = f.layer.id;
      const p = f.properties || {};

      if (layerId === 'layer-cameras-clusters') {
        const [lon, lat] = f.geometry.coordinates;
        m.easeTo({ center: [lon, lat], zoom: Math.min(13, m.getZoom() + 2.6), duration: 550 });
        return;
      }

      if (layerId === 'layer-cameras-points') this.callbacks.onSelectEntity?.('camera', p.id);
      else if (layerId === 'layer-flights') this.callbacks.onSelectEntity?.('flight', p.id);
      else if (layerId === 'layer-vessels') this.callbacks.onSelectEntity?.('vessel', p.id);
      else if (layerId === 'layer-fires-points') this.callbacks.onSelectEntity?.('fire', p.id);
      else if (layerId === 'layer-events') this.callbacks.onSelectEntity?.('event', p.id);
    });

    // Crisp hover cursor & minimal informative tooltip
    const interactiveLayers = [
      'layer-events',
      'layer-flights',
      'layer-vessels',
      'layer-cameras-points',
      'layer-cameras-clusters',
      'layer-fires-points',
    ];

    for (const lid of interactiveLayers) {
      m.on('mouseenter', lid, (e) => {
        if (this.callbacks.isSweepMode && this.callbacks.isSweepMode()) return;
        m.getCanvas().style.cursor = 'pointer';
        const f = e.features?.[0];
        if (!f) return;
        const p = f.properties || {};
        let html = '';
        if (lid === 'layer-cameras-clusters') {
          html = `<strong>${t('ttCamsCount', { n: fmtNum(p.point_count) })}</strong><div style="color:#98adc2">${t('ttClusterHint')}</div>`;
        } else if (lid === 'layer-cameras-points') {
          html = `<strong>${p.name}</strong><div style="color:#22c7e5">${p.city}, ${p.country}</div>`;
        } else if (lid === 'layer-flights') {
          html = `<strong>${p.callsign}</strong> · ${p.airline}<div style="color:#98adc2">${p.route || ''} · ${fmtNum(p.altFt)} ft</div>`;
        } else if (lid === 'layer-vessels') {
          const flags = [];
          if (p.sanctioned) flags.push(`<span style="color:#ff3b5c;font-weight:700">${t('ttFlagSanctioned')}</span>`);
          if (p.aisDark) flags.push(`<span style="color:#f59e0b;font-weight:700">${t('ttFlagDark')}</span>`);
          if (p.aisSpoofing) flags.push(`<span style="color:#e879f9;font-weight:700">${t('ttFlagSpoof')}</span>`);
          html = `<strong>${p.name}</strong> ${flags.join(' ')}<div style="color:#98adc2">${p.vesselType} · ${p.speedKts} kts</div>`;
        } else if (lid === 'layer-fires-points') {
          html = `<strong>${t('ttFireTitle', { frp: p.frp })}</strong><div style="color:#ff9f1c">${p.region} (${p.satellite})</div>`;
        } else if (lid === 'layer-events') {
          html = `<strong>${p.title}</strong><div style="color:#98adc2">${p.categoryLabel} · ${p.source}</div>`;
        }
        this.popup.setLngLat(f.geometry.coordinates).setHTML(html).addTo(m);
      });

      m.on('mouseleave', lid, () => {
        m.getCanvas().style.cursor = this.callbacks.isSweepMode?.() ? 'crosshair' : '';
        this.popup.remove();
      });
    }
  }

  setCamerasData(geojson) {
    if (!this.map) return;
    // Register dynamic GPU cluster badge sprites
    for (const f of geojson.features || []) {
      if (f.properties?.cluster) {
        f.properties.spriteId = this._ensureClusterSprite(
          f.properties.point_count_abbr,
          f.properties.point_count,
          Boolean(f.properties.hasVerified)
        );
      }
    }
    this.lastData.cameras = geojson;
    this.map.getSource('src-cameras')?.setData(geojson);
  }

  setFlightsData(flights) {
    if (!this.map) return;
    const fc = {
      type: 'FeatureCollection',
      features: flights.map((fl) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [fl.lon, fl.lat] },
        properties: {
          id: fl.id,
          callsign: fl.callsign,
          airline: fl.airline,
          route: fl.route,
          altFt: fl.altFt,
          heading: fl.heading,
          category: fl.category,
          spriteId:
            fl.category === 'emergency' ? 'plane-emergency' :
            fl.category === 'military' ? 'plane-military' :
            fl.category === 'cargo' ? 'plane-cargo' : 'plane-commercial',
        }
      }))
    };
    this.lastData.flights = fc;
    this.map.getSource('src-flights')?.setData(fc);
  }

  setVesselsData(vessels) {
    if (!this.map) return;
    const shipFeatures = [];
    const vectorFeatures = [];

    for (const v of vessels) {
      const spriteId = v.sanctioned
        ? 'ship-sanctioned'
        : v.aisDark
          ? 'ship-dark'
          : v.aisSpoofing
            ? 'ship-spoof'
            : 'ship-normal';
      shipFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
        properties: {
          id: v.id,
          name: v.name,
          vesselType: v.vesselType,
          speedKts: v.speedKts,
          course: v.course,
          sanctioned: v.sanctioned,
          aisDark: v.aisDark,
          aisSpoofing: v.aisSpoofing,
          spriteId,
        }
      });

      if (v.lkp && Array.isArray(v.lkp)) {
        vectorFeatures.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: [v.lkp, [v.lon, v.lat]] },
          properties: { id: v.id, sanctioned: v.sanctioned, aisDark: v.aisDark }
        });
      }
    }

    const fc = { type: 'FeatureCollection', features: shipFeatures };
    const vfc = { type: 'FeatureCollection', features: vectorFeatures };
    this.lastData.vessels = fc;
    this.lastData.darkVectors = vfc;
    this.map.getSource('src-vessels')?.setData(fc);
    this.map.getSource('src-dark-vectors')?.setData(vfc);
  }

  setFiresData(fires) {
    if (!this.map) return;
    const fc = {
      type: 'FeatureCollection',
      features: fires.map((f) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
        properties: {
          id: f.id,
          frp: f.frp,
          confidence: f.confidence,
          region: f.region,
          satellite: f.satellite,
        }
      }))
    };
    this.lastData.fires = fc;
    this.map.getSource('src-fires')?.setData(fc);
  }

  setEventsData(events) {
    if (!this.map) return;
    const fc = {
      type: 'FeatureCollection',
      features: events.map((e) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [e.lon, e.lat] },
        properties: {
          id: e.id,
          title: e.title,
          categoryLabel: e.categoryLabel,
          severity: e.severity,
          source: e.source,
          spriteId:
            e.severity === 'critical' ? 'evt-critical' :
            e.severity === 'high' ? 'evt-high' :
            e.severity === 'elevated' ? 'evt-elevated' : 'evt-info',
        }
      }))
    };
    this.lastData.events = fc;
    this.map.getSource('src-events')?.setData(fc);
  }

  setFlightTrail(coords) {
    if (!this.map) return;
    const fc = coords && coords.length > 1
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} }] }
      : EMPTY_FC;
    this.map.getSource('src-flight-trail')?.setData(fc);
  }

  setProximityCircle(lat, lon, radiusKm) {
    if (!this.map) return;
    const fc = (lat != null && lon != null) ? makeCirclePolygon(lon, lat, radiusKm) : EMPTY_FC;
    this.map.getSource('src-proximity')?.setData(fc);
  }

  setLayerVisibility(name, visible) {
    this.layerVisibility[name] = visible;
    this._applyLayerVisibilities();
  }

  setCamHeatmap(enabled) {
    this.camHeatmapMode = enabled;
    this._applyLayerVisibilities();
  }

  _applyLayerVisibilities() {
    const m = this.map;
    if (!m) return;
    const setVis = (id, vis) => {
      if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', vis ? 'visible' : 'none');
    };
    setVis('layer-cameras-clusters', this.layerVisibility.cameras && !this.camHeatmapMode);
    setVis('layer-cameras-points', this.layerVisibility.cameras && !this.camHeatmapMode);
    setVis('layer-cameras-heat', this.layerVisibility.cameras && this.camHeatmapMode);
    setVis('layer-flights', this.layerVisibility.flights);
    setVis('layer-flight-trail', this.layerVisibility.flights);
    setVis('layer-vessels', this.layerVisibility.vessels);
    setVis('layer-dark-vectors', this.layerVisibility.vessels);
    setVis('layer-fires-heat', this.layerVisibility.fires);
    setVis('layer-fires-points', this.layerVisibility.fires);
    setVis('layer-events', this.layerVisibility.events);
  }

  setBasemap(theme) {
    if (!this.map || this.currentBasemap === theme) return;
    this.currentBasemap = theme;
    const isLight = theme === 'light';
    document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');

    const m = this.map;
    const setVis = (id, vis) => {
      if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', vis ? 'visible' : 'none');
    };
    setVis('basemap-dark-base', theme === 'dark');
    setVis('basemap-dark-ref', theme === 'dark');
    setVis('basemap-sat-base', theme === 'satellite');
    setVis('basemap-sat-ref', theme === 'satellite');
    setVis('basemap-light-base', theme === 'light');

    m.setPaintProperty('bg-ocean', 'background-color', isLight ? '#d8e6f2' : '#091119');
    m.setPaintProperty('fallback-land-fill', 'fill-color', isLight ? '#eef2f6' : '#13202c');
    m.setPaintProperty('fallback-land-line', 'line-color', isLight ? '#b4c5d6' : '#263a4f');
    m.setPaintProperty('fallback-graticule', 'line-color', isLight ? 'rgba(67, 87, 107, 0.14)' : 'rgba(56, 189, 248, 0.08)');
  }

  toggleProjection() {
    this.isGlobe = !this.isGlobe;
    if (this.map && typeof this.map.setProjection === 'function') {
      this.map.setProjection({ type: this.isGlobe ? 'globe' : 'mercator' });
      // Keep symbol icons crisp and oriented consistently in Globe projection
      const align = this.isGlobe ? 'viewport' : 'map';
      for (const lid of ['layer-vessels', 'layer-flights']) {
        if (this.map.getLayer(lid)) {
          this.map.setLayoutProperty(lid, 'icon-rotation-alignment', align);
        }
      }
      if (this.isGlobe) {
        this.map.easeTo({ center: [108, 4], zoom: 2.35, duration: 650 });
      }
      // Refresh viewport cameras for full globe bounds
      setTimeout(() => {
        if (this.callbacks.onViewportChange) {
          this.callbacks.onViewportChange(this.getBoundsAndZoom());
        }
      }, 700);
    }
    return this.isGlobe;
  }

  setSweepCursor(active) {
    if (this.map) {
      this.map.getCanvas().style.cursor = active ? 'crosshair' : '';
    }
  }

  flyTo(lon, lat, zoom = 9.5) {
    if (!this.map) return;
    this.map.flyTo({ center: [lon, lat], zoom, speed: 1.45, curve: 1.25 });
  }

  getBoundsAndZoom() {
    if (!this.map) return { west: -180, south: -85, east: 180, north: 85, zoom: 2 };
    const zoom = this.map.getZoom();
    if (this.isGlobe && zoom < 3.5) {
      return { west: -180, south: -85, east: 180, north: 85, zoom };
    }
    const b = this.map.getBounds();
    return {
      west: b.getWest(),
      south: b.getSouth(),
      east: b.getEast(),
      north: b.getNorth(),
      zoom,
    };
  }
}
