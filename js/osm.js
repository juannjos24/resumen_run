// Datos del escenario: OpenStreetMap (Overpass API) y relieve real (teselas Terrarium, dominio público).
// No requiere llaves de API. Las respuestas se guardan en caché del navegador.

import { hash01 } from './geo.js';

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const TERRAIN_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const CACHE = 'resumen-run-mapas-v1';

function strHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16) + s.length.toString(16);
}

async function overpass(query) {
  const key = 'https://cache.invalid/overpass/' + strHash(query);
  let cache = null;
  try { cache = await caches.open(CACHE); } catch { /* sin caché (file://) */ }
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit.json();
  }
  let lastErr;
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = OVERPASS[attempt % OVERPASS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const json = JSON.parse(text);
      if (!json.elements) throw new Error('respuesta sin datos');
      if (json.remark && /timed out|out of memory/i.test(json.remark)) throw new Error(json.remark);
      if (cache) {
        try { await cache.put(key, new Response(text, { headers: { 'Content-Type': 'application/json' } })); } catch { /* cuota */ }
      }
      return json;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1200 + attempt * 1500));
    }
  }
  throw new Error('OpenStreetMap (Overpass) no respondió: ' + (lastErr && lastErr.message));
}

const bboxStr = (b) => `(${b.s.toFixed(5)},${b.w.toFixed(5)},${b.n.toFixed(5)},${b.e.toFixed(5)})`;

const MAJOR = { motorway: 0, trunk: 0, primary: 0, motorway_link: 1, trunk_link: 1, primary_link: 1, secondary: 1, tertiary: 1 };
const GREEN = /^(park|garden|nature_reserve|golf_course|forest|grass|meadow|recreation_ground|cemetery|village_green|wood|scrub)$/;

/** Une tramos abiertos de un multipolígono en anillos cerrados. */
function stitchRings(ways) {
  const rings = [];
  const open = [];
  for (const w of ways) {
    if (w.length < 2) continue;
    const a = w[0], b = w[w.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) rings.push(w);
    else open.push(w.slice());
  }
  const eq = (p, q) => Math.abs(p[0] - q[0]) < 1e-3 && Math.abs(p[1] - q[1]) < 1e-3;
  while (open.length) {
    let cur = open.pop();
    let grew = true;
    while (grew && !eq(cur[0], cur[cur.length - 1])) {
      grew = false;
      for (let i = 0; i < open.length; i++) {
        const o = open[i];
        const tail = cur[cur.length - 1];
        if (eq(o[0], tail)) cur = cur.concat(o.slice(1));
        else if (eq(o[o.length - 1], tail)) cur = cur.concat(o.slice(0, -1).reverse());
        else continue;
        open.splice(i, 1); grew = true; break;
      }
    }
    if (cur.length >= 4 && eq(cur[0], cur[cur.length - 1])) rings.push(cur);
  }
  return rings;
}

function buildingHeight(tags, id, area) {
  let h = parseFloat(tags.height);
  if (isFinite(h) && h > 0) return Math.min(h, 320);
  const lv = parseFloat(tags['building:levels']);
  if (isFinite(lv) && lv > 0) return Math.min(lv * 3.2 + 1, 320);
  // Sin dato de altura en OSM: estimación neutra (2 a 5 niveles) según la huella.
  const r = hash01(id);
  const base = area > 2500 ? 14 : area > 600 ? 10 : 7;
  return base + r * 7;
}

function ringArea(r) {
  let a = 0;
  for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
  return Math.abs(a) / 2;
}

/**
 * Descarga el escenario.
 * @param bbox   {s,w,n,e} zona completa (avenidas, parques, agua)
 * @param tiles  lista de {s,w,n,e} cerca de las rutas (edificios y calles menores)
 */
export async function fetchCity({ bbox, tiles, proj, onProgress = () => {} }) {
  const out = { roads: [], greens: [], water: [], waterLines: [], buildings: [] };
  const toRing = (geom) => geom.filter(Boolean).map((g) => proj.toXZ(g.lat, g.lon));

  onProgress(0.02, 'Descargando avenidas, parques y agua (OpenStreetMap)…');
  const b = bboxStr(bbox);
  const q1 = `[out:json][timeout:120];(
way["highway"~"^(motorway|trunk|primary|secondary|tertiary|motorway_link|trunk_link|primary_link)$"]${b};
way["leisure"~"^(park|garden|nature_reserve|golf_course)$"]${b};
way["landuse"~"^(forest|grass|meadow|recreation_ground|cemetery|village_green)$"]${b};
way["natural"~"^(wood|scrub|water)$"]${b};
way["waterway"~"^(river|canal|riverbank)$"]${b};
relation["leisure"~"^(park|nature_reserve)$"]${b};
relation["natural"~"^(water|wood)$"]${b};
relation["landuse"="forest"]${b};
);out geom qt;`;
  const base = await overpass(q1);
  for (const el of base.elements) {
    const t = el.tags || {};
    if (el.type === 'way' && el.geometry) {
      const pts = toRing(el.geometry);
      if (t.highway) { out.roads.push({ pts, cls: MAJOR[t.highway] ?? 1, name: t.name }); continue; }
      const closed = pts.length >= 4 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
      if (t.natural === 'water' || t.waterway === 'riverbank') { if (closed) out.water.push(pts); continue; }
      if (t.waterway) { out.waterLines.push(pts); continue; }
      if (closed && GREEN.test(t.leisure || t.landuse || t.natural || '')) out.greens.push(pts);
    } else if (el.type === 'relation' && el.members) {
      const outers = el.members.filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => toRing(m.geometry));
      const rings = stitchRings(outers);
      if (t.natural === 'water') out.water.push(...rings);
      else out.greens.push(...rings);
    }
  }

  // Edificios y calles menores, por lotes de teselas cercanas a las rutas.
  const BATCH = 6;
  const seen = new Set();
  for (let i = 0; i < tiles.length; i += BATCH) {
    onProgress(0.08 + 0.72 * (i / Math.max(1, tiles.length)), `Descargando edificios y calles (${Math.min(i + BATCH, tiles.length)}/${tiles.length})…`);
    const group = tiles.slice(i, i + BATCH);
    const q = `[out:json][timeout:120];(${group.map((t) => {
      const tb = bboxStr(t);
      return `way["building"]${tb};way["highway"~"^(residential|unclassified|living_street|pedestrian|footway|path|cycleway|track)$"]${tb};`;
    }).join('')});out geom qt;`;
    let res;
    try { res = await overpass(q); } catch (err) { console.warn(err); continue; }
    for (const el of res.elements) {
      if (el.type !== 'way' || !el.geometry || seen.has(el.id)) continue;
      seen.add(el.id);
      const t = el.tags || {};
      const pts = toRing(el.geometry);
      if (t.highway) { out.roads.push({ pts, cls: /footway|path|cycleway|track|pedestrian/.test(t.highway) ? 3 : 2 }); continue; }
      if (pts.length < 4) continue;
      const area = ringArea(pts);
      if (area < 12) continue;
      out.buildings.push({ ring: pts, h: buildingHeight(t, el.id, area), id: el.id });
    }
  }
  return out;
}

// ---------- Relieve ----------

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo cargar ' + url));
    img.src = url;
  });
}

/**
 * Malla de elevación real alrededor de la ciudad.
 * Devuelve { n, xs[n], zs[n], elev Float32Array(n*n) } en metros (coordenadas locales).
 */
export async function fetchTerrain({ lat, lon, proj, zoom = 10, span = 5, res = 128, onProgress = () => {} }) {
  const n2 = 2 ** zoom;
  const tx = Math.floor(((lon + 180) / 360) * n2);
  const latR = (lat * Math.PI) / 180;
  const ty = Math.floor(((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n2);
  const half = Math.floor(span / 2);
  const n = span * res;
  const elev = new Float32Array(n * n);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = res;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  let done = 0;
  const jobs = [];
  const imgs = [];
  for (let j = 0; j < span; j++) {
    for (let i = 0; i < span; i++) {
      const x = tx - half + i, y = ty - half + j;
      jobs.push(loadImage(TERRAIN_URL(zoom, ((x % n2) + n2) % n2, y)).then((img) => {
        imgs.push({ img, i, j });
        onProgress(++done / (span * span));
      }).catch(() => { onProgress(++done / (span * span)); }));
    }
  }
  await Promise.all(jobs);
  if (!imgs.length) return null;
  for (const { img, i, j } of imgs) {
    ctx.clearRect(0, 0, res, res);
    ctx.drawImage(img, 0, 0, res, res);
    const d = ctx.getImageData(0, 0, res, res).data;
    for (let py = 0; py < res; py++) {
      for (let px = 0; px < res; px++) {
        const k = (py * res + px) * 4;
        elev[(j * res + py) * n + i * res + px] = d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768;
      }
    }
  }
  const xs = new Float32Array(n), zs = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const fx = tx - half + (k + 0.5) / res;
    const fy = ty - half + (k + 0.5) / res;
    const lo = (fx / n2) * 360 - 180;
    const la = (Math.atan(Math.sinh(Math.PI * (1 - (2 * fy) / n2))) * 180) / Math.PI;
    xs[k] = proj.toXZ(lat, lo)[0];
    zs[k] = proj.toXZ(la, lon)[1];
  }
  return { n, xs, zs, elev };
}

/** Curvas de nivel (marching squares). Devuelve Float32Array de segmentos [x,y,z, x,y,z, ...]. */
export function contourSegments(terrain, heightFn, { interval = 100, minLevel = -Infinity } = {}) {
  const { n, xs, zs, elev } = terrain;
  const out = [];
  const edge = (xa, za, ea, xb, zb, eb, L) => {
    const t = (L - ea) / (eb - ea);
    const x = xa + (xb - xa) * t, z = za + (zb - za) * t;
    return [x, heightFn(L, x, z), z];
  };
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = elev[j * n + i], b = elev[j * n + i + 1];
      const c = elev[(j + 1) * n + i + 1], d = elev[(j + 1) * n + i];
      const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
      const first = Math.max(Math.ceil(lo / interval), Math.ceil(minLevel / interval));
      for (let L = first * interval; L < hi; L += interval) {
        if (L <= lo) continue;
        const pts = [];
        if ((a < L) !== (b < L)) pts.push(edge(xs[i], zs[j], a, xs[i + 1], zs[j], b, L));
        if ((b < L) !== (c < L)) pts.push(edge(xs[i + 1], zs[j], b, xs[i + 1], zs[j + 1], c, L));
        if ((c < L) !== (d < L)) pts.push(edge(xs[i + 1], zs[j + 1], c, xs[i], zs[j + 1], d, L));
        if ((d < L) !== (a < L)) pts.push(edge(xs[i], zs[j + 1], d, xs[i], zs[j], a, L));
        for (let k = 0; k + 1 < pts.length; k += 2) out.push(...pts[k], ...pts[k + 1]);
      }
    }
  }
  return new Float32Array(out);
}

/** Nombre de la ciudad a partir de coordenadas (Nominatim). Opcional: si falla devuelve ''. */
export async function reverseCity(lat, lon) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=es&lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`);
    if (!res.ok) return '';
    const j = await res.json();
    const a = j.address || {};
    return a.city || a.town || a.municipality || a.county || a.state || '';
  } catch { return ''; }
}
