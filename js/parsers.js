// Lectores de datos: Samsung Health (zip), exportación de Strava (zip) y archivos GPX / TCX / FIT.
// Todo ocurre en el navegador; ningún archivo sale del equipo.
//
// Actividad normalizada:
// { id, source, name, type, start (ms UTC), offsetMin, distance (m), duration (s), gain (m),
//   points: [[lat, lon, alt|null], ...] }

import { ZipReader, BlobReader, TextWriter, Uint8ArrayWriter, configure } from '../vendor/zip.js';
import { trackDistance, elevationGain } from './geo.js';

configure({ useWebWorkers: false });

// ---------- CSV ----------
export function parseCSV(text) {
  const rows = [];
  let row = [], cur = '', q = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const num = (v) => {
  if (v == null || v === '') return null;
  const n = parseFloat(String(v).replace(',', '.'));
  return isFinite(n) ? n : null;
};

// ---------- Tipos de actividad ----------
const SAMSUNG_TYPES = {
  1001: 'walk', 1002: 'run', 11007: 'ride', 13001: 'hike', 13003: 'hike',
  14001: 'swim', 15002: 'gym', 15003: 'gym', 15005: 'gym', 15006: 'gym',
};
export const TYPE_LABELS = {
  run: 'Carrera', walk: 'Caminata', ride: 'Ciclismo', hike: 'Senderismo',
  swim: 'Natación', gym: 'Gimnasio', other: 'Otro',
};
function normType(s) {
  s = String(s || '').toLowerCase();
  if (/run|carrera|correr|course|lauf|corsa|corrida|^9$|jog/.test(s)) return 'run';
  if (/walk|camina|march|^10$/.test(s)) return 'walk';
  if (/ride|cycl|bici|cicl|bik|^1$/.test(s)) return 'ride';
  if (/hik|sender|excurs/.test(s)) return 'hike';
  if (/swim|nata/.test(s)) return 'swim';
  return 'other';
}

async function gunzip(u8) {
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([u8]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---------- GPX / TCX ----------
function parseXML(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('XML inválido');
  return doc;
}
const childText = (el, tag) => {
  const c = el.getElementsByTagNameNS('*', tag)[0];
  return c ? c.textContent.trim() : null;
};

export function parseGPX(text) {
  const doc = parseXML(text);
  const points = [], times = [];
  for (const p of doc.getElementsByTagNameNS('*', 'trkpt')) {
    const lat = num(p.getAttribute('lat')), lon = num(p.getAttribute('lon'));
    if (lat == null || lon == null) continue;
    points.push([lat, lon, num(childText(p, 'ele'))]);
    const t = childText(p, 'time');
    times.push(t ? Date.parse(t) : NaN);
  }
  const trk = doc.getElementsByTagNameNS('*', 'trk')[0];
  const meta = doc.getElementsByTagNameNS('*', 'metadata')[0];
  const valid = times.filter((t) => isFinite(t));
  return {
    name: trk ? childText(trk, 'name') : null,
    type: trk ? childText(trk, 'type') : null,
    start: valid.length ? valid[0] : (meta && Date.parse(childText(meta, 'time') || '')) || null,
    duration: valid.length > 1 ? (valid[valid.length - 1] - valid[0]) / 1000 : null,
    points,
  };
}

export function parseTCX(text) {
  const doc = parseXML(text.trimStart());
  const points = [], times = [];
  for (const p of doc.getElementsByTagNameNS('*', 'Trackpoint')) {
    const t = childText(p, 'Time');
    const lat = num(childText(p, 'LatitudeDegrees')), lon = num(childText(p, 'LongitudeDegrees'));
    if (t) times.push(Date.parse(t));
    if (lat == null || lon == null) continue;
    points.push([lat, lon, num(childText(p, 'AltitudeMeters'))]);
  }
  let duration = 0, distance = 0;
  for (const lap of doc.getElementsByTagNameNS('*', 'Lap')) {
    for (const c of lap.children) {
      if (c.localName === 'TotalTimeSeconds') duration += num(c.textContent) || 0;
      if (c.localName === 'DistanceMeters') distance += num(c.textContent) || 0;
    }
  }
  const act = doc.getElementsByTagNameNS('*', 'Activity')[0];
  return {
    name: null,
    type: act ? act.getAttribute('Sport') : null,
    start: times.length ? times[0] : null,
    duration: duration || (times.length > 1 ? (times[times.length - 1] - times[0]) / 1000 : null),
    distance: distance || null,
    points,
  };
}

// ---------- FIT (decodificador mínimo: mensajes record y session) ----------
const FIT_EPOCH = 631065600;
const FIT_SPORT = { 1: 'run', 2: 'ride', 5: 'swim', 11: 'walk', 17: 'hike' };

export function parseFIT(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const headerSize = dv.getUint8(0);
  if (String.fromCharCode(...u8.subarray(8, 12)) !== '.FIT') throw new Error('No es un archivo FIT');
  const end = Math.min(u8.length, headerSize + dv.getUint32(4, true));
  const defs = {};
  const points = [], times = [];
  const session = {};
  let pos = headerSize, lastTs = 0;

  const readField = (off, size, base, le) => {
    switch (base & 0x1f) {
      case 0: case 2: case 10: case 13: return dv.getUint8(off);
      case 1: return dv.getInt8(off);
      case 3: return size >= 2 ? dv.getInt16(off, le) : null;
      case 4: case 11: { const v = size >= 2 ? dv.getUint16(off, le) : null; return v === 0xffff ? null : v; }
      case 5: { const v = size >= 4 ? dv.getInt32(off, le) : null; return v === 0x7fffffff ? null : v; }
      case 6: case 12: { const v = size >= 4 ? dv.getUint32(off, le) : null; return v === 0xffffffff ? null : v; }
      default: return null;
    }
  };

  while (pos < end) {
    const h = dv.getUint8(pos++);
    if (h & 0x80) { // encabezado con timestamp comprimido
      const local = (h >> 5) & 0x3;
      const def = defs[local];
      if (!def) break;
      const tOff = h & 0x1f;
      lastTs = ((lastTs & ~0x1f) | tOff) + (tOff < (lastTs & 0x1f) ? 0x20 : 0);
      readData(def, lastTs);
    } else if (h & 0x40) { // definición
      const local = h & 0x0f;
      const le = dv.getUint8(pos + 1) === 0;
      const global = dv.getUint16(pos + 2, le);
      const n = dv.getUint8(pos + 4);
      pos += 5;
      const fields = [];
      let size = 0;
      for (let i = 0; i < n; i++) {
        fields.push({ num: dv.getUint8(pos), size: dv.getUint8(pos + 1), base: dv.getUint8(pos + 2) });
        size += dv.getUint8(pos + 1);
        pos += 3;
      }
      if (h & 0x20) { // campos de desarrollador
        const nd = dv.getUint8(pos++);
        for (let i = 0; i < nd; i++) { size += dv.getUint8(pos + 1); pos += 3; }
      }
      defs[local] = { global, le, fields, size };
    } else {
      const def = defs[h & 0x0f];
      if (!def) break;
      readData(def, null);
    }
  }

  function readData(def, compressedTs) {
    const start = pos;
    pos += def.size;
    if (def.global !== 20 && def.global !== 18) return;
    const v = {};
    let off = start;
    for (const f of def.fields) {
      v[f.num] = readField(off, f.size, f.base, def.le);
      off += f.size;
    }
    if (v[253] != null) lastTs = v[253];
    const ts = v[253] != null ? v[253] : compressedTs;
    if (def.global === 20) {
      if (v[0] != null && v[1] != null) {
        const lat = v[0] * (180 / 2147483648), lon = v[1] * (180 / 2147483648);
        if (lat !== 0 || lon !== 0) {
          const altRaw = v[78] != null ? v[78] : v[2];
          points.push([lat, lon, altRaw != null ? altRaw / 5 - 500 : null]);
        }
      }
      if (ts) times.push((ts + FIT_EPOCH) * 1000);
    } else {
      if (v[2] != null) session.start = (v[2] + FIT_EPOCH) * 1000;
      if (v[7] != null) session.duration = (session.duration || 0) + v[7] / 1000;
      if (v[9] != null) session.distance = (session.distance || 0) + v[9] / 100;
      if (v[22] != null) session.gain = (session.gain || 0) + v[22];
      if (v[5] != null) session.type = FIT_SPORT[v[5]] || 'other';
    }
  }

  return {
    name: null,
    type: session.type || null,
    start: session.start || (times.length ? times[0] : null),
    duration: session.duration || (times.length > 1 ? (times[times.length - 1] - times[0]) / 1000 : null),
    distance: session.distance || null,
    gain: session.gain != null ? session.gain : null,
    points,
  };
}

async function parseTrackBytes(name, u8) {
  let lower = name.toLowerCase();
  if (lower.endsWith('.gz')) { u8 = await gunzip(u8); lower = lower.slice(0, -3); }
  if (lower.endsWith('.fit')) return parseFIT(u8);
  const text = new TextDecoder().decode(u8);
  if (lower.endsWith('.gpx')) return parseGPX(text);
  if (lower.endsWith('.tcx')) return parseTCX(text);
  return null;
}

function fromTrack(track, { id, source, fallbackName }) {
  if (!track || !track.start) return null;
  const pts = track.points || [];
  return {
    id, source,
    name: track.name || fallbackName,
    type: normType(track.type) === 'other' && !track.type ? 'run' : normType(track.type),
    typeGuessed: !track.type,
    start: track.start,
    offsetMin: -new Date(track.start).getTimezoneOffset(),
    distance: track.distance != null ? track.distance : trackDistance(pts),
    duration: track.duration || 0,
    gain: track.gain != null ? track.gain : elevationGain(pts),
    points: pts,
  };
}

// ---------- Samsung Health ----------
const SH = 'com.samsung.health.exercise.';

function parseSamsungTime(s) { // "2026-02-06 00:24:56.944" en UTC
  if (!s) return NaN;
  return Date.parse(s.replace(' ', 'T') + 'Z');
}
function parseOffset(s) { // "UTC-0600"
  const m = /UTC([+-])(\d{2})(\d{2})/.exec(s || '');
  return m ? (m[1] === '-' ? -1 : 1) * (parseInt(m[2]) * 60 + parseInt(m[3])) : 0;
}

async function loadSamsung(entries, log) {
  const csvs = entries
    .filter((e) => /com\.samsung\.shealth\.exercise\.\d+\.csv$/.test(e.filename))
    .sort((a, b) => a.filename.match(/(\d+)\.csv$/)[1].localeCompare(b.filename.match(/(\d+)\.csv$/)[1]));
  if (!csvs.length) return [];
  const csvEntry = csvs[csvs.length - 1]; // la exportación más reciente contiene todo el historial
  const exportDir = csvEntry.filename.slice(0, csvEntry.filename.lastIndexOf('/') + 1);
  log(`Samsung Health: leyendo ${csvEntry.filename.split('/').pop()}`);

  const locIndex = new Map();
  for (const e of entries) {
    if (!e.filename.endsWith('.com.samsung.health.exercise.location_data.json')) continue;
    const base = e.filename.slice(e.filename.lastIndexOf('/') + 1);
    if (!locIndex.has(base) || e.filename.startsWith(exportDir)) locIndex.set(base, e);
  }

  const rows = parseCSV(await csvEntry.getData(new TextWriter()));
  const header = rows[1];
  const ix = {};
  header.forEach((h, i) => { ix[h] = i; });
  const get = (r, k) => (ix[k] != null ? r[ix[k]] : '');

  const acts = [];
  for (const r of rows.slice(2)) {
    if (r.length < 10) continue;
    const start = parseSamsungTime(get(r, SH + 'start_time'));
    if (!isFinite(start)) continue;
    const code = parseInt(get(r, SH + 'exercise_type'));
    acts.push({
      id: 'sh:' + get(r, SH + 'datauuid'),
      source: 'samsung',
      name: get(r, 'title') || get(r, SH + 'comment') || '',
      type: SAMSUNG_TYPES[code] || 'other',
      start,
      offsetMin: parseOffset(get(r, SH + 'time_offset')),
      distance: num(get(r, SH + 'distance')) || 0,
      duration: (num(get(r, SH + 'duration')) || 0) / 1000,
      gain: num(get(r, SH + 'altitude_gain')) || 0,
      points: [],
      _loc: locIndex.get(get(r, SH + 'location_data')) || null,
    });
  }
  return acts;
}

async function loadSamsungPoints(act) {
  if (!act._loc) return;
  const data = JSON.parse(await act._loc.getData(new TextWriter()));
  act.points = data
    .filter((p) => p.latitude != null && p.longitude != null && !(p.accuracy > 60))
    .map((p) => [p.latitude, p.longitude, p.altitude != null ? p.altitude : null]);
  delete act._loc;
}

// ---------- Strava (exportación completa de la cuenta) ----------
const STRAVA_COLS = {
  id: [['Activity ID', 'ID de actividad'], 0],
  date: [['Activity Date', 'Fecha de la actividad'], 1],
  name: [['Activity Name', 'Nombre de la actividad'], 2],
  type: [['Activity Type', 'Tipo de actividad'], 3],
  elapsed: [['Elapsed Time', 'Tiempo transcurrido'], 5],
  distanceKm: [['Distance', 'Distancia'], 6],
  filename: [['Filename', 'Nombre de archivo'], 12],
  moving: [['Moving Time', 'Tiempo en movimiento'], 16],
  distanceM: [[], 17],
  gain: [['Elevation Gain', 'Desnivel positivo'], 20],
};

const MONTHS_ANY = {
  jan: 0, ene: 0, feb: 1, mar: 2, apr: 3, abr: 3, may: 4, jun: 5, jul: 6, aug: 7, ago: 7,
  sep: 8, set: 8, oct: 9, nov: 10, dec: 11, dic: 11,
};
function parseStravaDate(s) { // "Dec 14, 2026, 6:45:10 PM" (UTC) o variantes localizadas
  if (!s) return NaN;
  let t = Date.parse(s + ' UTC');
  if (isFinite(t)) return t;
  const m = /(\d{1,2})\s+(?:de\s+)?([a-záéíóú]{3})[a-z.]*\s+(?:de\s+)?(\d{4}),?\s+(\d{1,2}):(\d{2}):(\d{2})/i.exec(s);
  if (m && MONTHS_ANY[m[2].toLowerCase()] != null) {
    return Date.UTC(+m[3], MONTHS_ANY[m[2].toLowerCase()], +m[1], +m[4], +m[5], +m[6]);
  }
  return NaN;
}

async function loadStrava(entries, log) {
  const csvEntry = entries.find((e) => /(^|\/)activities\.csv$/.test(e.filename));
  if (!csvEntry) return [];
  log('Strava: leyendo activities.csv');
  const root = csvEntry.filename.slice(0, csvEntry.filename.length - 'activities.csv'.length);
  const byName = new Map(entries.map((e) => [e.filename, e]));
  const rows = parseCSV(await csvEntry.getData(new TextWriter()));
  const header = rows[0];
  const col = {};
  for (const [k, [names, fallback]] of Object.entries(STRAVA_COLS)) {
    let i = -1;
    for (const n of names) { i = header.indexOf(n); if (i >= 0) break; }
    col[k] = i >= 0 ? i : fallback;
  }
  // "Elapsed Time" y "Distance" aparecen dos veces: la segunda "Distance" viene en metros.
  const second = header.indexOf('Distance', col.distanceKm + 1);
  col.distanceM = second >= 0 ? second : 17;

  const acts = [];
  for (const r of rows.slice(1)) {
    if (r.length < 7) continue;
    const start = parseStravaDate(r[col.date]);
    const distM = num(r[col.distanceM]);
    const file = r[col.filename];
    acts.push({
      id: 'st:' + r[col.id],
      source: 'strava',
      name: r[col.name] || '',
      type: normType(r[col.type]),
      start,
      offsetMin: isFinite(start) ? -new Date(start).getTimezoneOffset() : 0,
      distance: distM != null ? distM : (num(r[col.distanceKm]) || 0) * 1000,
      duration: num(r[col.moving]) || num(r[col.elapsed]) || 0,
      gain: num(r[col.gain]) || 0,
      points: [],
      _file: file ? byName.get(root + file) || null : null,
    });
  }
  return acts;
}

async function loadStravaPoints(act) {
  if (!act._file) return;
  const e = act._file;
  delete act._file;
  try {
    const track = await parseTrackBytes(e.filename, await e.getData(new Uint8ArrayWriter()));
    if (!track) return;
    act.points = track.points || [];
    if (!isFinite(act.start) && track.start) {
      act.start = track.start;
      act.offsetMin = -new Date(track.start).getTimezoneOffset();
    }
    if (!act.distance) act.distance = track.distance || trackDistance(act.points);
    if (!act.duration) act.duration = track.duration || 0;
  } catch (err) {
    console.warn('No se pudo leer', e.filename, err);
  }
}

// ---------- API ----------

/**
 * Lee los archivos subidos y devuelve un "catálogo": actividades con sus datos de resumen.
 * Los puntos GPS se cargan después, solo para lo que se va a dibujar (ver loadPoints).
 */
export async function readFiles(files, log = () => {}) {
  const acts = [];
  const sources = new Set();
  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      log(`Abriendo ${file.name} (${(file.size / 1048576).toFixed(0)} MB)…`);
      const reader = new ZipReader(new BlobReader(file));
      const entries = await reader.getEntries();
      const samsung = await loadSamsung(entries, log);
      const strava = await loadStrava(entries, log);
      if (samsung.length) sources.add('Samsung Health');
      if (strava.length) sources.add('Strava');
      acts.push(...samsung, ...strava);
      if (!samsung.length && !strava.length) {
        // zip genérico con tracks sueltos
        let n = 0;
        for (const e of entries) {
          if (!/\.(gpx|tcx|fit)(\.gz)?$/i.test(e.filename)) continue;
          try {
            const track = await parseTrackBytes(e.filename, await e.getData(new Uint8ArrayWriter()));
            const a = fromTrack(track, { id: 'f:' + e.filename, source: 'archivo', fallbackName: '' });
            if (a) { acts.push(a); n++; }
          } catch (err) { console.warn(e.filename, err); }
        }
        if (n) sources.add('GPX/FIT');
        else log(`⚠ ${file.name}: no se reconoció como exportación de Samsung Health ni de Strava.`);
      }
    } else if (/\.(gpx|tcx|fit)(\.gz)?$/.test(lower)) {
      try {
        const track = await parseTrackBytes(file.name, new Uint8Array(await file.arrayBuffer()));
        const a = fromTrack(track, { id: 'f:' + file.name, source: 'archivo', fallbackName: '' });
        if (a) { acts.push(a); sources.add('GPX/FIT'); }
        else log(`⚠ ${file.name}: sin fecha u hora, se omitió.`);
      } catch (err) { log(`⚠ ${file.name}: ${err.message}`); }
    } else {
      log(`⚠ ${file.name}: formato no soportado.`);
    }
  }
  const valid = acts.filter((a) => isFinite(a.start));
  if (valid.length < acts.length) log(`⚠ ${acts.length - valid.length} actividades sin fecha legible se omitieron.`);
  valid.sort((a, b) => a.start - b.start);
  return { activities: valid, sources: [...sources] };
}

export const localDate = (a) => new Date(a.start + a.offsetMin * 60000); // usar getters UTC
export const actYear = (a) => localDate(a).getUTCFullYear();
export const actMonth = (a) => localDate(a).getUTCMonth();

/** Carga los puntos GPS de las actividades elegidas y elimina duplicados entre fuentes. */
export async function loadPoints(acts, onProgress = () => {}) {
  let i = 0;
  for (const a of acts) {
    if (a._loc) await loadSamsungPoints(a);
    else if (a._file) await loadStravaPoints(a);
    onProgress(++i / acts.length);
  }
  return dedupe(acts);
}

/** La misma carrera registrada en el reloj (Samsung) y sincronizada a Strava cuenta una sola vez. */
export function dedupe(acts) {
  const sorted = [...acts].sort((a, b) => a.start - b.start);
  const out = [];
  let removed = 0;
  for (const a of sorted) {
    const dup = out.find((b) =>
      b.source !== a.source &&
      Math.abs(b.start - a.start) < 10 * 60000 &&
      Math.abs(b.distance - a.distance) <= 0.2 * Math.max(a.distance, b.distance, 1));
    if (!dup) { out.push(a); continue; }
    removed++;
    if (a.points.length > dup.points.length) dup.points = a.points;
    if (!dup.name && a.name) dup.name = a.name;
    if (a.source === 'strava' && a.name) dup.name = a.name;
  }
  return { activities: out, removed };
}
