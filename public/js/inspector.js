/**
 * TerraWatch Contextual Right-Side OSINT Inspector (i18n-enabled)
 * ----------------------------------------------------------------
 * Renders dossiers for CCTV cameras, flights, maritime vessels
 * (OFAC/EU Sanctions & AIS-Dark ship analysis), satellite fires,
 * global events, and Tactical Proximity Sweep reports.
 */

import { ICONS } from './icons.js';
import { mountCameraMonitor } from './cctvMonitor.js';
import { t, fmtNum, tCamCat, tEventCat, tSeverity, tConfidence, tMetricKey, tRelTime } from './i18n.js';

let activeMonitorCleanup = null;

function clearActiveMonitor() {
  if (activeMonitorCleanup) {
    activeMonitorCleanup();
    activeMonitorCleanup = null;
  }
}

function fmtCoord(lat, lon) {
  const ns = lat < 0 ? 'S' : 'N';
  const ew = lon < 0 ? 'W' : 'E';
  return `${Math.abs(lat).toFixed(4)}° ${ns}, ${Math.abs(lon).toFixed(4)}° ${ew}`;
}

export class InspectorController {
  constructor(handlers) {
    this.drawer = document.getElementById('right-inspector');
    this.badgeEl = document.getElementById('inspector-badge');
    this.titleEl = document.getElementById('inspector-title');
    this.contentEl = document.getElementById('inspector-content');
    this.handlers = handlers;
    this.lastRender = null;

    document.getElementById('btn-close-inspector').addEventListener('click', () => this.close());
  }

  open(badgeText, badgeClass, title) {
    clearActiveMonitor();
    this.badgeEl.textContent = badgeText;
    this.badgeEl.className = `entity-badge ${badgeClass}`;
    this.titleEl.textContent = title;
    this.drawer.hidden = false;
  }

  close() {
    clearActiveMonitor();
    this.lastRender = null;
    this.drawer.hidden = true;
    this.handlers.onClose?.();
  }

  rerender() {
    if (!this.lastRender || this.drawer.hidden) return;
    const { kind, data, extra } = this.lastRender;
    if (kind === 'camera') this.showCamera(data);
    else if (kind === 'flight') this.showFlight(data);
    else if (kind === 'vessel') this.showVessel(data);
    else if (kind === 'fire') this.showFire(data);
    else if (kind === 'event') this.showEvent(data);
    else if (kind === 'proximity') this.showProximityReport(data, extra);
  }

  showCamera(cam) {
    this.lastRender = { kind: 'camera', data: cam };
    const hasDirect = Boolean(cam.hasDirectFeed || cam.youtubeId || cam.mp4Url || cam.hlsUrl || cam.imageUrl || cam.embedUrl);
    const badgeText = cam.youtubeId
      ? t('badgeCamYoutube')
      : cam.mp4Url
        ? t('badgeCamMp4')
        : cam.hlsUrl
          ? t('badgeCamHls')
          : cam.imageUrl
            ? t('badgeCamSnap')
            : t('badgeCamIndexed');
    const badgeClass = hasDirect ? 'tag-vessel' : 'tag-camera';

    this.open(badgeText, badgeClass, cam.name);

    const streetViewUrl = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${cam.lat},${cam.lon}`;

    this.contentEl.innerHTML = `
      <div id="inspector-cam-stage"></div>
      ${!hasDirect ? `
        <div class="alert-dossier">
          <div class="alert-dossier-head">
            <span>${t('restrictedTitle')}</span>
            <span class="mono-num">Z17</span>
          </div>
          <p>${t('restrictedBody', { az: cam.azimuth ?? 0 })}</p>
        </div>
      ` : ''}
      <div class="kv-grid">
        <div class="kv-item">
          <span class="kv-key">${t('kvLocation')}</span>
          <span class="kv-val">${cam.city}, ${cam.country}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvCategory')}</span>
          <span class="kv-val">${tCamCat(cam.category, cam.categoryLabel || cam.category)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvSource')}</span>
          <span class="kv-val">${cam.source}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvStatusAz')}</span>
          <span class="kv-val mono-num">${cam.status === 'online' ? 'ONLINE' : 'DEGRADED'} · ${cam.azimuth ?? 0}°</span>
        </div>
        <div class="kv-item" style="grid-column: span 2;">
          <span class="kv-key">${t('kvCoordsCorridor')}</span>
          <span class="kv-val mono-num">${fmtCoord(cam.lat, cam.lon)} — ${cam.road || cam.region}</span>
        </div>
      </div>
      <div class="inspector-actions">
        ${!hasDirect ? `<button id="btn-ins-nearest-live" class="primary-btn" type="button">${ICONS.camera} ${t('btnNearestLive')}</button>` : ''}
        <button id="btn-ins-sweep" class="${hasDirect ? 'primary-btn' : 'secondary-btn'}" type="button">${ICONS.radar} ${t('btnSweep50')}</button>
        <a class="secondary-btn" href="${streetViewUrl}" target="_blank" rel="noopener noreferrer">${ICONS.external} ${t('btnStreetView')}</a>
        <a class="secondary-btn" href="${cam.portalUrl || '#'}" target="_blank" rel="noopener noreferrer">${ICONS.external} ${t('btnOfficialPortal')}</a>
      </div>
    `;

    const stage = document.getElementById('inspector-cam-stage');
    activeMonitorCleanup = mountCameraMonitor(stage, cam);

    document.getElementById('btn-ins-sweep').addEventListener('click', () => {
      this.handlers.onSweep?.(cam.lat, cam.lon, 50, cam.name);
    });
    const nearestBtn = document.getElementById('btn-ins-nearest-live');
    if (nearestBtn) {
      nearestBtn.addEventListener('click', () => {
        this.handlers.onOpenNearestLive?.(cam.lat, cam.lon);
      });
    }
  }

  showFlight(fl) {
    this.lastRender = { kind: 'flight', data: fl };
    const isEmg = fl.category === 'emergency';
    const isMil = fl.category === 'military';
    this.open(
      isEmg ? t('badgeEmgSquawk', { sqk: fl.squawk }) : isMil ? t('badgeMilIsr') : fl.category === 'cargo' ? t('badgeCargo') : t('badgeFlight'),
      isEmg ? 'tag-danger' : isMil ? 'tag-mil' : 'tag-flight',
      `${fl.callsign} — ${fl.airline}`
    );

    const altMeters = Math.round(fl.altFt * 0.3048);
    const speedKmh = Math.round(fl.speedKts * 1.852);
    const vRateLabel = fl.verticalRateFpm > 100
      ? `+${fl.verticalRateFpm} fpm (${t('climbing')})`
      : fl.verticalRateFpm < -100
        ? `${fl.verticalRateFpm} fpm (${t('descending')})`
        : `0 fpm (${t('levelFlight')})`;

    this.contentEl.innerHTML = `
      ${fl.mission ? `
        <div class="alert-dossier ${isEmg ? 'is-danger' : 'is-warn'}">
          <div class="alert-dossier-head">
            <span>${isEmg ? t('alertEmgTitle') : t('alertMilTitle')}</span>
            <span class="mono-num">SQK ${fl.squawk}</span>
          </div>
          <p>${fl.mission}</p>
        </div>
      ` : ''}

      <div class="kv-grid">
        <div class="kv-item">
          <span class="kv-key">${t('kvRoute')}</span>
          <span class="kv-val">${fl.route || 'Live ADS-B Vector'}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvAircraftIcao')}</span>
          <span class="kv-val mono-num">${fl.aircraft} · ${fl.icao24.toUpperCase()}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvAltitude')}</span>
          <span class="kv-val mono-num">${fmtNum(fl.altFt)} ft (${fmtNum(altMeters)} m)</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvSpeed')}</span>
          <span class="kv-val mono-num">${fl.speedKts} kts (${speedKmh} km/h)</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvHeadingVrate')}</span>
          <span class="kv-val mono-num">${fl.heading}° · ${vRateLabel}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvCountrySquawk')}</span>
          <span class="kv-val">${fl.country} · <span class="mono-num">${fl.squawk}</span></span>
        </div>
        <div class="kv-item" style="grid-column: span 2;">
          <span class="kv-key">${t('kvPosSource')}</span>
          <span class="kv-val mono-num">${fmtCoord(fl.lat, fl.lon)} · ${fl.source}</span>
        </div>
      </div>

      <div class="inspector-actions">
        <button id="btn-ins-sweep" class="primary-btn" type="button">${ICONS.radar} ${t('btnScanBelow')}</button>
      </div>
    `;

    document.getElementById('btn-ins-sweep').addEventListener('click', () => {
      this.handlers.onSweep?.(fl.lat, fl.lon, 120, fl.callsign);
    });
  }

  showVessel(v) {
    this.lastRender = { kind: 'vessel', data: v };
    const badgeText = v.sanctioned && v.aisDark
      ? t('badgeSancDark')
      : v.sanctioned
        ? t('badgeSanctioned')
        : v.aisDark
          ? t('badgeAisDark')
          : v.aisSpoofing
            ? t('badgeSpoofing')
            : t('badgeVessel');

    const badgeClass = v.sanctioned
      ? 'tag-danger'
      : v.aisDark
        ? 'tag-warn'
        : v.aisSpoofing
          ? 'tag-spoof'
          : 'tag-vessel';

    this.open(badgeText, badgeClass, v.name);

    const riskColor = v.riskScore >= 85 ? '#ff3b5c' : v.riskScore >= 65 ? '#f59e0b' : '#22c58b';

    this.contentEl.innerHTML = `
      ${v.sanctioned ? `
        <div class="alert-dossier is-danger">
          <div class="alert-dossier-head">
            <span>${t('dossierSanctions')}</span>
            <span class="mono-num">${v.sanctionBody || 'OFAC / EU'}</span>
          </div>
          <p>${v.osintNote || ''}</p>
          <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ink-secondary);margin-top:2px;">
            <span>${t('dossierDesignation')}: <strong class="mono-num">${v.sanctionDate || '2026'}</strong></span>
            <span>${t('dossierRisk')}: <strong class="mono-num" style="color:${riskColor}">${v.riskScore}/100</strong></span>
          </div>
          <div class="meter-bar"><div class="meter-fill" style="width:${v.riskScore}%;background:${riskColor};"></div></div>
        </div>
      ` : ''}

      ${v.aisDark ? `
        <div class="alert-dossier is-warn">
          <div class="alert-dossier-head">
            <span>${t('dossierDark')}</span>
            <span class="mono-num">${t('dossierOffHours', { h: v.darkHours })}</span>
          </div>
          <p>${v.osintNote || ''}</p>
          <div class="kv-grid" style="margin-top:4px;">
            <div class="kv-item">
              <span class="kv-key">${t('dossierGap')}</span>
              <span class="kv-val mono-num">${v.gapDistanceNm || 0} NM</span>
            </div>
            <div class="kv-item">
              <span class="kv-key">${t('dossierSar')}</span>
              <span class="kv-val">${v.sarConfirmed ? t('sarConfirmed') : t('sarEstimated')}</span>
            </div>
          </div>
        </div>
      ` : ''}

      ${v.aisSpoofing && !v.sanctioned ? `
        <div class="alert-dossier is-warn">
          <div class="alert-dossier-head">
            <span>${t('dossierSpoof')}</span>
            <span class="mono-num">GNSS ANOMALY</span>
          </div>
          <p>${v.osintNote}</p>
        </div>
      ` : ''}

      <div class="kv-grid">
        <div class="kv-item">
          <span class="kv-key">${t('kvVesselType')}</span>
          <span class="kv-val">${v.vesselType}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvFlag')}</span>
          <span class="kv-val">${v.flag}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">IMO / MMSI</span>
          <span class="kv-val mono-num">${v.imo} / ${v.mmsi}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvSpeedCourse')}</span>
          <span class="kv-val mono-num">${v.speedKts} kts · ${v.course}°</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvDraughtDest')}</span>
          <span class="kv-val">${v.draught} m · ${v.destination}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvWaters')}</span>
          <span class="kv-val">${v.region}</span>
        </div>
        <div class="kv-item" style="grid-column: span 2;">
          <span class="kv-key">${v.aisDark ? t('kvCoordsSar') : t('kvCoordsAis')}</span>
          <span class="kv-val mono-num">${fmtCoord(v.lat, v.lon)}${v.lkp ? ` (LKP: ${fmtCoord(v.lkp[1], v.lkp[0])})` : ''}</span>
        </div>
      </div>

      <div class="inspector-actions">
        <button id="btn-ins-sweep" class="primary-btn" type="button">${ICONS.radar} ${t('btnScanVessel')}</button>
      </div>
    `;

    document.getElementById('btn-ins-sweep').addEventListener('click', () => {
      this.handlers.onSweep?.(v.lat, v.lon, 120, v.name);
    });
  }

  showFire(fire) {
    this.lastRender = { kind: 'fire', data: fire };
    this.open(t('badgeFire'), 'tag-fire', `${fire.region}`);
    const pct = Math.min(100, Math.round((fire.frp / 200) * 100));
    const confLabel = tConfidence(fire.confidence);

    this.contentEl.innerHTML = `
      <div class="alert-dossier is-warn">
        <div class="alert-dossier-head">
          <span>${t('dossierFrp')}</span>
          <span class="mono-num accent-fire">${fire.frp} MW</span>
        </div>
        <div class="meter-bar"><div class="meter-fill" style="width:${pct}%;background:linear-gradient(90deg,#ff9f1c,#ff5a26,#ff3b5c);"></div></div>
        <p>${t('fireSummary', { sat: fire.satellite, conf: confLabel, pct: fire.confidencePct })}</p>
      </div>

      <div class="kv-grid">
        <div class="kv-item">
          <span class="kv-key">${t('kvBrightness')}</span>
          <span class="kv-val mono-num">${fire.brightness} K (${(fire.brightness - 273.15).toFixed(1)} °C)</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvSensorMode')}</span>
          <span class="kv-val">${fire.satellite} · ${fire.dayNight === 'D' ? t('dayPass') : t('nightPass')}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvAcqTime')}</span>
          <span class="kv-val">${tRelTime(fire.acqTime)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('kvRegionCountry')}</span>
          <span class="kv-val">${fire.country}</span>
        </div>
        <div class="kv-item" style="grid-column: span 2;">
          <span class="kv-key">${t('kvFireCoords')}</span>
          <span class="kv-val mono-num">${fmtCoord(fire.lat, fire.lon)} · ${fire.source}</span>
        </div>
      </div>

      <div class="inspector-actions">
        <button id="btn-ins-sweep" class="primary-btn" type="button">${ICONS.radar} ${t('btnScanFire')}</button>
      </div>
    `;

    document.getElementById('btn-ins-sweep').addEventListener('click', () => {
      this.handlers.onSweep?.(fire.lat, fire.lon, 100, fire.region);
    });
  }

  showEvent(ev) {
    this.lastRender = { kind: 'event', data: ev };
    const sevClass = ev.severity === 'critical' ? 'tag-danger' : ev.severity === 'high' ? 'tag-fire' : ev.severity === 'elevated' ? 'tag-warn' : 'tag-info';
    this.open(`${tEventCat(ev.category, ev.categoryLabel).toUpperCase()} · ${tSeverity(ev.severity)}`, sevClass, ev.title);

    const cards = [
      ...Object.entries(ev.metrics || {}).map(([k, val]) => ({
        key: tMetricKey(k),
        val,
        mono: true,
      })),
      { key: t('kvIntelSource'), val: ev.source, mono: false },
      { key: t('kvImpactRadius'), val: `${ev.radiusKm || 50} km`, mono: true },
    ];
    const hasOddCount = cards.length % 2 === 1;
    const sweepR = Math.min(200, Math.max(60, ev.radiusKm || 80));

    this.contentEl.innerHTML = `
      <div class="alert-dossier ${ev.severity === 'critical' ? 'is-danger' : 'is-warn'}">
        <div class="alert-dossier-head">
          <span>${t('dossierEventSummary')}</span>
          <span class="mono-num">${tRelTime(ev.timestamp)}</span>
        </div>
        <p>${ev.summary}</p>
      </div>

      <div class="kv-grid">
        ${cards.map((c, idx) => `
          <div class="kv-item"${hasOddCount && idx === cards.length - 1 ? ' style="grid-column: span 2;"' : ''}>
            <span class="kv-key">${c.key}</span>
            <span class="kv-val${c.mono ? ' mono-num' : ''}">${c.val}</span>
          </div>
        `).join('')}
        <div class="kv-item" style="grid-column: span 2;">
          <span class="kv-key">${t('kvLocCoords')}</span>
          <span class="kv-val mono-num">${ev.region} · ${fmtCoord(ev.lat, ev.lon)}</span>
        </div>
      </div>

      <div class="inspector-actions">
        <button id="btn-ins-sweep" class="primary-btn" type="button">${ICONS.radar} ${t('btnCorrelateEvent', { r: sweepR })}</button>
        ${ev.url ? `<a class="secondary-btn" href="${ev.url}" target="_blank" rel="noopener noreferrer">${ICONS.external} ${t('btnOfficialSource')}</a>` : ''}
      </div>
    `;

    document.getElementById('btn-ins-sweep').addEventListener('click', () => {
      this.handlers.onSweep?.(ev.lat, ev.lon, sweepR, ev.title);
    });
  }

  showProximityReport(data, heading) {
    this.lastRender = { kind: 'proximity', data, extra: heading };
    this.open(t('badgeSweep', { r: data.radiusKm }), 'tag-camera', heading || fmtCoord(data.center.lat, data.center.lon));

    const camRows = data.cameras.items.map(c => `
      <button class="sweep-row" data-pick-type="camera" data-pick-id="${c.id}" type="button">
        <div class="search-item-main">
          <span class="search-item-title">${c.name}</span>
          <span class="search-item-sub">${c.city} · ${c.source}</span>
        </div>
        <span class="mono-num" style="font-size:11px;color:var(--c-camera)">${c.distanceKm} km</span>
      </button>
    `).join('');

    const vesselRows = data.vessels.items.map(v => `
      <button class="sweep-row" data-pick-type="vessel" data-pick-id="${v.id}" type="button">
        <div class="search-item-main">
          <span class="search-item-title">${v.name}</span>
          <span class="search-item-sub">${v.sanctioned ? t('ttFlagSanctioned') : v.aisDark ? t('ttFlagDark') : v.vesselType} · ${v.flag}</span>
        </div>
        <span class="mono-num" style="font-size:11px;color:${v.sanctioned ? '#ff3b5c' : v.aisDark ? '#f59e0b' : 'var(--c-vessel)'}">${v.distanceKm} km</span>
      </button>
    `).join('');

    const flightRows = data.flights.items.map(f => `
      <button class="sweep-row" data-pick-type="flight" data-pick-id="${f.id}" type="button">
        <div class="search-item-main">
          <span class="search-item-title">${f.callsign} · ${f.airline}</span>
          <span class="search-item-sub">${f.route || f.country} · ${fmtNum(f.altFt)} ft</span>
        </div>
        <span class="mono-num" style="font-size:11px;color:var(--c-flight)">${f.distanceKm} km</span>
      </button>
    `).join('');

    const fireRows = data.fires.items.map(f => `
      <button class="sweep-row" data-pick-type="fire" data-pick-id="${f.id}" type="button">
        <div class="search-item-main">
          <span class="search-item-title">${f.region}</span>
          <span class="search-item-sub">${f.satellite} · ${tConfidence(f.confidence)}</span>
        </div>
        <span class="mono-num" style="font-size:11px;color:var(--c-fire)">${f.frp} MW</span>
      </button>
    `).join('');

    this.contentEl.innerHTML = `
      <div class="kv-grid">
        <div class="kv-item">
          <span class="kv-key">${t('sweepCams')}</span>
          <span class="kv-val mono-num accent-cyan">${fmtNum(data.cameras.totalNearby)} ${t('unitCams')}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('sweepFlights')}</span>
          <span class="kv-val mono-num accent-blue">${fmtNum(data.flights.totalNearby)} ${t('unitFlights')}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('sweepVessels')}</span>
          <span class="kv-val mono-num accent-emerald">${fmtNum(data.vessels.totalNearby)} ${t('unitVessels')}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${t('sweepFires')}</span>
          <span class="kv-val mono-num accent-fire">${fmtNum(data.fires.totalNearby)} ${t('unitFires')}</span>
        </div>
      </div>

      ${camRows ? `<div class="sweep-group"><div class="sweep-group-head"><span>${t('grpNearbyCams')}</span><span class="mono-num">${data.cameras.items.length}/${fmtNum(data.cameras.totalNearby)}</span></div>${camRows}</div>` : ''}
      ${vesselRows ? `<div class="sweep-group"><div class="sweep-group-head"><span>${t('grpNearbyVessels')}</span><span class="mono-num">${data.vessels.items.length}</span></div>${vesselRows}</div>` : ''}
      ${flightRows ? `<div class="sweep-group"><div class="sweep-group-head"><span>${t('grpNearbyFlights')}</span><span class="mono-num">${data.flights.items.length}</span></div>${flightRows}</div>` : ''}
      ${fireRows ? `<div class="sweep-group"><div class="sweep-group-head"><span>${t('grpNearbyFires')}</span><span class="mono-num">${data.fires.items.length}</span></div>${fireRows}</div>` : ''}
      ${!camRows && !vesselRows && !flightRows && !fireRows ? `<div class="alert-dossier"><p>${t('sweepEmpty')}</p></div>` : ''}
    `;

    this.contentEl.querySelectorAll('[data-pick-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.handlers.onPickResult?.(btn.dataset.pickType, btn.dataset.pickId);
      });
    });
  }
}
