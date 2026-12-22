/**
 * TerraWatch Real CCTV Feed Monitor
 * ---------------------------------
 * ZERO fake animations or moving boxes. Supports 3 honest playback modes:
 * 1. Live HLS Video (`cam.hlsUrl`) via hls.js / native HLS (direct -> /api/proxy/hls retry)
 * 2. Live Photographic Traffic Snapshot (`cam.imageUrl`) auto-refreshed every 18s
 *    (direct <img referrerpolicy="no-referrer"> -> /api/proxy/image retry)
 * 3. High-Resolution ESRI World Imagery Satellite Z17 aerial view with SVG FOV azimuth cone
 *    for geo-indexed nodes whose operator does not expose an open unauthenticated stream.
 */

import { t } from './i18n.js';

const activeCleanups = new Set();

export function disposeAllMonitors() {
  for (const fn of activeCleanups) {
    try { fn(); } catch {}
  }
  activeCleanups.clear();
}

function fmtCoord(lat, lon) {
  return `${Math.abs(lat).toFixed(4)}°${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(4)}°${lon < 0 ? 'W' : 'E'}`;
}

function appendBadgeOverlays(containerEl, cam, badgeText, badgeClass, rightText) {
  const top = document.createElement('div');
  top.className = 'cctv-overlay-top';
  top.innerHTML = `
    <span class="${badgeClass}">${badgeText}</span>
    <span class="cam-pill-meta">${rightText || cam.resolution || 'LIVE'}</span>
  `;

  const bot = document.createElement('div');
  bot.className = 'cctv-overlay-bot';
  bot.innerHTML = `
    <span>${cam.id} · AZ ${cam.azimuth ?? 0}°</span>
    <span>${fmtCoord(cam.lat, cam.lon)}</span>
  `;

  containerEl.appendChild(top);
  containerEl.appendChild(bot);
  return { top, bot };
}

function shouldCacheBust(urlStr) {
  try {
    const u = new URL(urlStr);
    // Avoid breaking signed URLs (e.g. images.data.gov.sg S3/CloudFront presigned links)
    if (u.hostname === 'images.data.gov.sg' || u.searchParams.has('Signature') || u.searchParams.has('X-Amz-Signature')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function withCacheBust(urlStr) {
  if (!shouldCacheBust(urlStr)) return urlStr;
  const sep = urlStr.includes('?') ? '&' : '?';
  return `${urlStr}${sep}t=${Date.now()}`;
}

/**
 * Mounts a genuine camera monitor inside `containerEl` and returns a cleanup function.
 */
export function mountCameraMonitor(containerEl, cam, opts = {}) {
  containerEl.innerHTML = '';
  containerEl.className = 'cctv-frame';

  const cleanups = [];
  let disposed = false;
  const registerCleanup = (fn) => cleanups.push(fn);
  const cleanupAll = () => {
    disposed = true;
    for (const fn of cleanups) {
      try { fn(); } catch {}
    }
    activeCleanups.delete(cleanupAll);
  };
  activeCleanups.add(cleanupAll);

  const isWall = Boolean(opts.compact);

  const mountFallback = (reasonText, allowRetry = false) => {
    if (disposed) return;
    containerEl.innerHTML = '';
    if (cam.imageUrl && opts._triedImage !== true) {
      mountLiveSnapshot(containerEl, cam, registerCleanup, () => {
        mountSatelliteOpticalView(containerEl, cam, { note: reasonText, allowRetry, isWall, onRetry: () => mountCameraMonitor(containerEl, cam, opts) });
      });
      return;
    }
    mountSatelliteOpticalView(containerEl, cam, {
      note: reasonText,
      allowRetry,
      embedUrl: cam.embedUrl,
      isWall,
      onRetry: () => mountCameraMonitor(containerEl, cam, opts),
    });
  };

  // Mode 1: 24/7 Public Live Broadcast (YouTube / EarthCam / NASA / Volcano / Airport)
  if (cam.youtubeId) {
    mountLiveYouTube(containerEl, cam, registerCleanup, isWall);
    return cleanupAll;
  }

  // Mode 2: Live MP4 Video Loop (e.g. London TfL JamCams)
  if (cam.mp4Url) {
    mountLiveMp4(containerEl, cam, registerCleanup, isWall, () => {
      opts._triedImage = false;
      mountFallback(t('monPhotoUnresponsive'), true);
    });
    return cleanupAll;
  }

  // Mode 3: Live HLS Video Stream (.m3u8)
  if (cam.hlsUrl) {
    mountLiveHls(containerEl, cam, registerCleanup, isWall, () => {
      opts._triedImage = false;
      mountFallback(t('monHlsUnresponsive'), true);
    });
    return cleanupAll;
  }

  // Mode 4: Live Photographic Traffic Snapshot (auto-refresh)
  if (cam.imageUrl) {
    mountLiveSnapshot(containerEl, cam, registerCleanup, () => {
      mountSatelliteOpticalView(containerEl, cam, {
        note: t('monPhotoUnresponsive'),
        allowRetry: true,
        isWall,
        onRetry: () => mountCameraMonitor(containerEl, cam, opts),
      });
    });
    return cleanupAll;
  }

  // Mode 5: Indexed Node without open direct stream -> Real ESRI Satellite Z17 aerial view
  mountSatelliteOpticalView(containerEl, cam, {
    note: isWall ? t('monStreamRestrictedWall') : t('monStreamRestricted'),
    allowRetry: false,
    embedUrl: cam.embedUrl,
    isWall,
  });
  return cleanupAll;
}

function mountLiveYouTube(containerEl, cam, registerCleanup) {
  const iframe = document.createElement('iframe');
  const params = new URLSearchParams({
    autoplay: '1',
    mute: '1',
    playsinline: '1',
    rel: '0',
    modestbranding: '1',
  });
  iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(cam.youtubeId)}?${params}`;
  iframe.title = cam.name;
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  iframe.allowFullscreen = true;
  iframe.loading = 'lazy';
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  containerEl.appendChild(iframe);

  appendBadgeOverlays(containerEl, cam, t('monLiveYoutube'), 'cam-pill-live', cam.resolution || '24/7 LIVE');

  registerCleanup(() => {
    iframe.src = 'about:blank';
  });
}

function mountLiveMp4(containerEl, cam, registerCleanup, isWall, onFail) {
  let playing = false;
  let settled = false;
  let reloadTimer = null;

  const video = document.createElement('video');
  video.muted = true;
  video.autoplay = true;
  video.loop = true;
  video.playsInline = true;
  video.controls = !isWall;
  containerEl.appendChild(video);

  const overlays = appendBadgeOverlays(containerEl, cam, t('monConnectingHls'), 'cam-pill-warn', cam.resolution || 'MP4');

  const markPlaying = () => {
    if (settled && playing) return;
    playing = true;
    settled = true;
    clearTimeout(watchdog);
    const badge = overlays.top.querySelector('span');
    if (badge) {
      badge.className = 'cam-pill-live';
      badge.textContent = t('monLiveMp4');
    }
  };

  video.addEventListener('playing', markPlaying);
  video.addEventListener('loadeddata', markPlaying);
  video.addEventListener('error', () => {
    if (!playing && !settled) {
      settled = true;
      clearTimeout(watchdog);
      onFail();
    }
  });

  const watchdog = setTimeout(() => {
    if (!playing && !settled) {
      settled = true;
      onFail();
    }
  }, 7000);

  video.src = cam.mp4Url;
  video.play().catch(() => {});

  // Refresh TfL JamCam MP4 loop every 90s to stay current
  reloadTimer = setInterval(() => {
    if (!playing) return;
    const sep = cam.mp4Url.includes('?') ? '&' : '?';
    video.src = `${cam.mp4Url}${sep}t=${Date.now()}`;
    video.play().catch(() => {});
  }, 90000);

  registerCleanup(() => {
    settled = true;
    clearTimeout(watchdog);
    clearInterval(reloadTimer);
    video.pause();
    video.removeAttribute('src');
    video.load();
  });
}

function mountLiveHls(containerEl, cam, registerCleanup, isWall, onFail) {
  let hlsInstance = null;
  let proxyAttempted = false;
  let playing = false;
  let settled = false;

  const video = document.createElement('video');
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.controls = !isWall;
  containerEl.appendChild(video);

  const overlays = appendBadgeOverlays(containerEl, cam, t('monConnectingHls'), 'cam-pill-warn', cam.resolution || 'HLS');

  const markPlaying = () => {
    if (settled && playing) return;
    playing = true;
    settled = true;
    clearTimeout(watchdog);
    const badge = overlays.top.querySelector('span');
    if (badge) {
      badge.className = 'cam-pill-live';
      badge.textContent = t('monLiveHls');
    }
  };

  video.addEventListener('playing', markPlaying);
  video.addEventListener('loadeddata', markPlaying);

  const failOnceOrFallback = () => {
    if (playing || settled) return;
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch {}
      hlsInstance = null;
    }
    if (!proxyAttempted) {
      proxyAttempted = true;
      startStream(`/api/proxy/hls?url=${encodeURIComponent(cam.hlsUrl)}`);
    } else {
      settled = true;
      clearTimeout(watchdog);
      onFail();
    }
  };

  const watchdog = setTimeout(() => {
    if (!playing) failOnceOrFallback();
  }, 6500);

  function startStream(streamUrl) {
    if (window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({
        enableWorker: false,
        lowLatencyMode: false,
        manifestLoadingTimeOut: 5500,
        levelLoadingTimeOut: 5500,
        fragLoadingTimeOut: 5500,
      });
      hlsInstance = hls;
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (data?.fatal) failOnceOrFallback();
      });
      hls.loadSource(streamUrl);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {});
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = streamUrl;
      video.onerror = () => failOnceOrFallback();
      video.play().catch(() => {});
    } else {
      failOnceOrFallback();
    }
  }

  if (window.location.protocol === 'https:' && cam.hlsUrl.startsWith('http://')) {
    proxyAttempted = true;
    startStream(`/api/proxy/hls?url=${encodeURIComponent(cam.hlsUrl)}`);
  } else {
    startStream(cam.hlsUrl);
  }

  registerCleanup(() => {
    settled = true;
    clearTimeout(watchdog);
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch {}
      hlsInstance = null;
    }
    video.pause();
    video.removeAttribute('src');
    video.load();
  });
}

function mountLiveSnapshot(containerEl, cam, registerCleanup, onFail) {
  let proxyAttempted = false;
  let loadedOnce = false;
  let timer = null;

  const img = document.createElement('img');
  img.alt = cam.name;
  img.referrerPolicy = 'no-referrer';
  containerEl.appendChild(img);

  const overlays = appendBadgeOverlays(containerEl, cam, t('monLoadingPhoto'), 'cam-pill-warn', cam.resolution || 'SNAPSHOT');

  const formatTime = () => new Date().toTimeString().slice(0, 8);

  img.addEventListener('load', () => {
    loadedOnce = true;
    const badge = overlays.top.querySelector('span');
    if (badge) {
      badge.className = 'cam-pill-live';
      badge.textContent = t('monLiveSnap');
    }
    const right = overlays.top.querySelectorAll('span')[1];
    if (right) {
      right.textContent = t('monUpdated', { t: formatTime() });
    }
  });

  img.addEventListener('error', () => {
    if (!loadedOnce && !proxyAttempted) {
      proxyAttempted = true;
      img.src = `/api/proxy/image?url=${encodeURIComponent(cam.imageUrl)}&t=${Date.now()}`;
    } else if (!loadedOnce) {
      clearInterval(timer);
      onFail();
    }
  });

  const loadFrame = () => {
    if (proxyAttempted) {
      img.src = `/api/proxy/image?url=${encodeURIComponent(cam.imageUrl)}&t=${Date.now()}`;
    } else {
      img.src = withCacheBust(cam.imageUrl);
    }
  };

  loadFrame();
  timer = setInterval(loadFrame, 18000);
  registerCleanup(() => clearInterval(timer));
}

/**
 * High-resolution ESRI World Imagery satellite Z17 view centered accurately
 * on (cam.lat, cam.lon) with a crisp SVG camera FOV azimuth cone.
 */
function mountSatelliteOpticalView(containerEl, cam, { note, allowRetry = false, embedUrl = null, isWall = false, onRetry } = {}) {
  const z = 17;
  const n = Math.pow(2, z);
  const latRad = (cam.lat * Math.PI) / 180;
  const tileXFloat = ((cam.lon + 180) / 360) * n;
  const tileYFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;

  const centerTileX = Math.floor(tileXFloat);
  const centerTileY = Math.floor(tileYFloat);
  const fracX = (tileXFloat - centerTileX) * 256;
  const fracY = (tileYFloat - centerTileY) * 256;

  // Position 3x3 256px tile mosaic centered around exact pixel coordinate inside container
  const stage = document.createElement('div');
  stage.className = 'cctv-sat-stage';

  const mosaic = document.createElement('div');
  mosaic.className = 'cctv-sat-grid';
  // Shift the 768x768 grid so (256 + fracX, 256 + fracY) aligns with 50% / 50% of container
  mosaic.style.left = `calc(50% - ${Math.round(256 + fracX)}px)`;
  mosaic.style.top = `calc(50% - ${Math.round(256 + fracY)}px)`;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const tx = ((centerTileX + dx) % n + n) % n;
      const ty = Math.max(0, Math.min(n - 1, centerTileY + dy));
      const tile = document.createElement('img');
      tile.alt = '';
      tile.decoding = 'async';
      tile.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${ty}/${tx}`;
      mosaic.appendChild(tile);
    }
  }
  stage.appendChild(mosaic);

  // Subtle dark optical vignette so badges & FOV cone pop clearly
  const vignette = document.createElement('div');
  vignette.className = 'cctv-sat-vignette';
  stage.appendChild(vignette);

  // Crisp SVG Camera FOV azimuth cone centered on the exact node location
  const az = Number(cam.azimuth || 0);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'cctv-fov-svg');
  svg.setAttribute('viewBox', '-80 -80 160 160');
  svg.innerHTML = `
    <g transform="rotate(${az})">
      <path d="M 0 0 L -26 -68 A 72 72 0 0 1 26 -68 Z" fill="rgba(34, 199, 229, 0.22)" stroke="rgba(34, 199, 229, 0.78)" stroke-width="1.2" />
    </g>
    <circle cx="0" cy="0" r="10" fill="rgba(9, 16, 23, 0.68)" stroke="rgba(34, 199, 229, 0.85)" stroke-width="1.5" />
    <circle cx="0" cy="0" r="3.6" fill="#22c7e5" />
  `;
  stage.appendChild(svg);
  containerEl.appendChild(stage);

  appendBadgeOverlays(containerEl, cam, t('monSatelliteZ17'), 'cam-pill-sim', `ESRI Z${z}`);

  if (note || (allowRetry && onRetry) || embedUrl) {
    const bar = document.createElement('div');
    bar.className = 'cctv-status-bar';
    const text = document.createElement('span');
    text.textContent = note || '';
    bar.appendChild(text);

    const actions = document.createElement('div');
    actions.className = 'cctv-status-actions';
    if (allowRetry && onRetry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ghost-btn-sm';
      btn.textContent = t('btnRetry');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onRetry();
      });
      actions.appendChild(btn);
    }
    if (embedUrl && !isWall) {
      const embedBtn = document.createElement('button');
      embedBtn.type = 'button';
      embedBtn.className = 'ghost-btn-sm';
      embedBtn.textContent = t('btnLoadEmbed');
      embedBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        containerEl.innerHTML = '';
        const iframe = document.createElement('iframe');
        iframe.src = embedUrl;
        iframe.style.cssText = 'width:100%;height:100%;border:0;background:#000;';
        iframe.allow = 'autoplay; fullscreen';
        iframe.referrerPolicy = 'no-referrer';
        containerEl.appendChild(iframe);
        appendBadgeOverlays(containerEl, cam, t('monOfficialEmbed'), 'cam-pill-live', 'HLS EMBED');
      });
      actions.appendChild(embedBtn);
    }
    if (actions.children.length > 0) bar.appendChild(actions);
    containerEl.appendChild(bar);
  }
}
