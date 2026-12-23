# TerraWatch — Global OSINT Interactive World Map

Live production deployment: **https://terrawatch-live.pages.dev**

A web-based Global OSINT Interactive World Map combining **215,464+ public & traffic CCTV cameras worldwide (12,866+ in Indonesia)**, **real-time ADS-B flight tracking & AIS maritime tracking (with OFAC/EU/UK sanctioned vessels, AIS-Dark ghost ships, and spoofing detection)**, **satellite wildfire hotspots (NASA FIRMS VIIRS/MODIS)**, and **global OSINT events (USGS Earthquakes, NASA EONET v3, regional advisories)** in 6 languages (`en`, `zh`, `hi`, `es`, `ar` RTL, `id`).

## Key Features

- **215,464+ Public CCTV & Traffic Cameras** — TypedArray spatial index (`<5 ms` viewport clustering, heatmap toggle, Indonesia & Global corridors), live HLS streams (via `hls.js` + CORS/HTTPS proxy), live traffic snapshots (Singapore LTA, Hong Kong TD, Finland Digitraffic, NYC DOT, Caltrans D4/D7), honest Z17 ESRI World Imagery satellite fallback with FOV azimuth cone for restricted nodes, and a **Multi-CCTV Monitoring Wall**.
- **Real-Time Aviation (ADS-B)** — OpenSky Network live feed + kinematic global fleet (commercial, cargo, military/ISR, emergency squawk 7700/7600) with flight trails.
- **Maritime Intelligence & Sanctions (AIS)** — Fintraffic Digitraffic live Baltic AIS + global shipping lanes featuring **Sanctioned Shadow Fleet** dossiers (`OFAC SDN / EU Reg 833/2014 / UK OFSI`), **AIS-Dark** ghost ship LKP → SAR vectors, and **AIS Spoofing** flags.
- **Satellite Fires & Global Events** — NASA FIRMS VIIRS/MODIS (optional free `MAP_KEY`), NASA EONET v3 open natural events, USGS live earthquakes, and **Tactical Proximity Sweep** (10–500 km radius correlation).
- **Interactive MapLibre GL v5** — Dark Chartroom, ESRI World Imagery Satellite, and Light Topographic styles, plus **3D Globe / Mercator** projection toggle and **6-language i18n** (default English, full Arabic RTL mirroring).

## Architecture (Isomorphic Client + Cloudflare Pages Edge)

To run smoothly inside **Cloudflare Pages Free Tier** (unlimited static bandwidth, 100k Worker requests/day, **10 ms CPU limit**):

- **Shared Geospatial Engines (`public/js/engines/*.mjs`)** — Zero-dependency pure ES modules shared between the local Node.js server (`server/server.mjs`) and the browser. On Cloudflare Pages, the 215k-camera index and kinematics run client-side (`<5 ms`, 0 Worker CPU).
- **Thin Edge Worker (`cloudflare/_worker.js`)** — Handles only lightweight (<2 ms CPU) routes:
  - `GET /api/bootstrap` (`mode: "cloudflare_edge"`)
  - `GET /api/proxy/image?url=...` (allowlisted live CCTV JPEG proxy)
  - `GET /api/proxy/hls?url=...` (allowlisted `.m3u8` playlist rewriting & `.ts` CORS/HTTPS proxy)
  - `GET|POST /api/edge/feed?source=cameras|aviation|maritime|events` (edge-cached upstream live feed relays)

## Local Development

```bash
npm install
npm start
```

Open **`http://127.0.0.1:8787`**.

## Cloudflare Pages Build

```bash
npm run build:pages
```

Outputs the ready-to-deploy bundle into `dist/` (rewriting `/vendor/*` to pinned jsDelivr CDN URLs and bundling `_worker.js` and `_routes.json`).
