/**
 * Builds the Cloudflare Pages deployment bundle into ./dist
 * - Copies all static assets from ./public (including isomorphic /js/engines/*.mjs)
 * - Rewrites /vendor/* scripts in dist/index.html to jsDelivr CDN (keeps bundle ~350 KB)
 * - Copies cloudflare/_worker.js and cloudflare/_routes.json into ./dist
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CF_DIR = path.join(ROOT, 'cloudflare');
const DIST_DIR = path.join(ROOT, 'dist');

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(s, d);
    } else {
      await fs.copyFile(s, d);
    }
  }
}

async function listFiles(dir, base = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFiles(full, base)));
    } else {
      const stat = await fs.stat(full);
      out.push({ rel: '/' + path.relative(base, full).replace(/\\/g, '/'), size: stat.size });
    }
  }
  return out;
}

await fs.rm(DIST_DIR, { recursive: true, force: true });
await copyDir(PUBLIC_DIR, DIST_DIR);

// Rewrite local /vendor/* references in dist/index.html to pinned jsDelivr CDN URLs
const indexHtmlPath = path.join(DIST_DIR, 'index.html');
let html = await fs.readFile(indexHtmlPath, 'utf8');
html = html
  .replace(
    '/vendor/maplibre-gl.css',
    'https://cdn.jsdelivr.net/npm/maplibre-gl@5.3.0/dist/maplibre-gl.css'
  )
  .replace(
    '/vendor/maplibre-gl.js',
    'https://cdn.jsdelivr.net/npm/maplibre-gl@5.3.0/dist/maplibre-gl.js'
  )
  .replace(
    '/vendor/hls.min.js',
    'https://cdn.jsdelivr.net/npm/hls.js@1.5.18/dist/hls.min.js'
  );
await fs.writeFile(indexHtmlPath, html, 'utf8');

// Copy Cloudflare Pages advanced mode Worker & routes config
await fs.copyFile(path.join(CF_DIR, '_worker.js'), path.join(DIST_DIR, '_worker.js'));
await fs.copyFile(path.join(CF_DIR, '_routes.json'), path.join(DIST_DIR, '_routes.json'));

const files = await listFiles(DIST_DIR);
const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
console.log(`[build:pages] Built ${files.length} files (${(totalBytes / 1024).toFixed(1)} KB) into dist/`);
for (const f of files.sort((a, b) => a.rel.localeCompare(b.rel))) {
  console.log(`  ${f.rel} (${(f.size / 1024).toFixed(1)} KB)`);
}
