// Interfaz: subir datos → configurar → vista previa → exportar.

import { readFiles, loadPoints, dedupe, actYear, localDate, TYPE_LABELS } from './parsers.js';
import { buildPlan, computeCamera, routeTiles, suggestMilestones, fmtDuration, fmtInt, T, W, H } from './plan.js';
import { fetchCity, fetchTerrain, reverseCity } from './osm.js';
import { RunScene } from './scene.js';
import { drawHUD, loadFonts } from './hud.js';
import { renderAudio } from './audio.js';
import { exportMP4, canExport } from './export.js';

const $ = (id) => document.getElementById(id);
const state = {
  catalog: [], sources: [], selected: [], milestones: null, plan: null, scene: null,
  audio: null, mapCache: new Map(), playing: false, ready: false, cityName: '',
};
window.rr = state; // para depurar desde la consola

const view = $('view');
const vctx = view.getContext('2d');

// ---------- Paso 1: archivos ----------
function log(msg) {
  const el = $('log');
  el.hidden = false;
  el.textContent += msg + '\n';
  el.scrollTop = el.scrollHeight;
}

async function onFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  $('drop').classList.add('over');
  try {
    const { activities, sources } = await readFiles(files, log);
    const ids = new Set(state.catalog.map((a) => a.id));
    state.catalog.push(...activities.filter((a) => !ids.has(a.id)));
    state.catalog.sort((a, b) => a.start - b.start);
    for (const s of sources) if (!state.sources.includes(s)) state.sources.push(s);
    log(`✓ ${activities.length} actividades encontradas (${sources.join(', ') || 'sin fuente reconocida'}).`);
    if (state.catalog.length) setupConfig();
  } catch (err) {
    console.error(err);
    log('✗ ' + err.message);
  } finally {
    $('drop').classList.remove('over');
  }
}
$('files').addEventListener('change', (e) => onFiles(e.target.files));
const drop = $('drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => onFiles(e.dataTransfer.files));

// ---------- Paso 2: configuración ----------
function setupConfig() {
  $('step-config').hidden = false;
  const years = [...new Set(state.catalog.map(actYear))].sort((a, b) => b - a);
  const runsByYear = (y) => state.catalog.filter((a) => actYear(a) === y && a.type === 'run').length;
  const best = years.find((y) => runsByYear(y) > 0) || years[0];
  $('year').innerHTML = years.map((y) => `<option value="${y}" ${y === best ? 'selected' : ''}>${y}</option>`).join('');
  refreshTypes();
}

function refreshTypes() {
  const year = +$('year').value;
  const counts = {};
  for (const a of state.catalog) if (actYear(a) === year) counts[a.type] = (counts[a.type] || 0) + 1;
  const order = ['run', 'walk', 'hike', 'ride', 'swim', 'gym', 'other'].filter((t) => counts[t]);
  const anyRun = !!counts.run;
  $('types').innerHTML = '<legend>Actividades a incluir</legend>' + order.map((t) =>
    `<label><input type="checkbox" value="${t}" ${t === 'run' || (!anyRun && order.length === 1) ? 'checked' : ''}> ${TYPE_LABELS[t]} (${counts[t]})</label>`).join('');
  state.milestones = null;
  refreshSelection();
}

function refreshSelection() {
  const year = +$('year').value;
  const types = new Set([...$('types').querySelectorAll('input:checked')].map((i) => i.value));
  const { activities, removed } = dedupe(state.catalog.filter((a) => actYear(a) === year && types.has(a.type)));
  state.selected = activities;
  const km = activities.reduce((s, a) => s + a.distance, 0) / 1000;
  const hours = activities.reduce((s, a) => s + a.duration, 0) / 3600;
  const gain = activities.reduce((s, a) => s + (a.gain || 0), 0);
  const noTrack = activities.filter((a) => !a._loc && !a._file && !a.points.length).length;
  const goal = +$('goal').value || 0;
  const notes = [];
  if (removed) notes.push(`${removed} duplicadas entre fuentes se cuentan una sola vez.`);
  if (noTrack) notes.push(`${noTrack} sin ruta GPS: suman a las cifras pero no se dibujan.`);
  if (goal > 0 && km < goal) notes.push(`La meta de ${fmtInt(goal)} km no se alcanzó (${Math.round((km / goal) * 100)} %): el video lo mostrará tal cual. Puedes ajustar la meta.`);
  $('summary').innerHTML = `
    <div><b>${fmtInt(km)}</b><span>km</span></div>
    <div><b>${activities.length}</b><span>carreras</span></div>
    <div><b>${fmtInt(Math.floor(hours))}</b><span>horas</span></div>
    <div><b>+${fmtInt(gain)}</b><span>m</span></div>
    ${notes.map((n) => `<p>${n}</p>`).join('')}`;
  if (!state.milestones) state.milestones = suggestMilestones(activities);
  renderMilestones();
  $('build').disabled = !activities.length;
}

function actLabel(a) {
  const d = localDate(a);
  const date = `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  return `${date} · ${(a.distance / 1000).toFixed(1)} km · ${fmtDuration(a.duration)}${a.name ? ' · ' + a.name : ''}`;
}

function renderMilestones() {
  const box = $('milestones');
  box.innerHTML = '';
  state.milestones.forEach((m, i) => {
    const row = document.createElement('div');
    row.className = 'ms';
    const sel = document.createElement('select');
    sel.innerHTML = state.selected.map((a) => `<option value="${a.id}">${actLabel(a).replace(/</g, '&lt;')}</option>`).join('');
    sel.value = m.actId;
    const name = Object.assign(document.createElement('input'), { type: 'text', value: m.name, placeholder: 'Nombre (p. ej. Medio Maratón CDMX)' });
    const val = Object.assign(document.createElement('input'), { type: 'text', value: m.value, placeholder: 'Tiempo' });
    const del = Object.assign(document.createElement('button'), { type: 'button', textContent: '×', title: 'Quitar' });
    sel.onchange = () => {
      m.actId = sel.value;
      const a = state.selected.find((x) => x.id === m.actId);
      if (a) { m.value = fmtDuration(a.duration); val.value = m.value; }
    };
    name.oninput = () => { m.name = name.value; };
    val.oninput = () => { m.value = val.value; };
    del.onclick = () => { state.milestones.splice(i, 1); renderMilestones(); };
    row.append(sel, name, val, del);
    box.append(row);
  });
}
$('add-ms').onclick = () => {
  const a = state.selected[state.selected.length - 1];
  if (!a) return;
  state.milestones.push({ actId: a.id, name: '', value: fmtDuration(a.duration) });
  renderMilestones();
};
$('year').onchange = refreshTypes;
$('types').onchange = () => { state.milestones = null; refreshSelection(); };
$('goal').oninput = refreshSelection;

// ---------- Construcción de la escena ----------
function setProgress(el, f, text) {
  el.hidden = false;
  el.firstElementChild.style.width = Math.round(f * 100) + '%';
  el.lastElementChild.textContent = text || '';
}

async function build() {
  const btn = $('build'), prog = $('progress');
  btn.disabled = true;
  stop();
  try {
    setProgress(prog, 0.02, 'Leyendo rutas GPS…');
    await loadFonts();
    const { activities } = await loadPoints(state.selected, (f) => setProgress(prog, 0.02 + 0.1 * f, 'Leyendo rutas GPS…'));
    const plan = buildPlan({
      activities, year: +$('year').value, goalKm: +$('goal').value || 0,
      milestones: state.milestones.filter((m) => m.name.trim()),
    });

    const key = JSON.stringify(plan.cityBounds.bbox);
    let map = state.mapCache.get(key);
    if (!map) {
      setProgress(prog, 0.14, 'Descargando relieve…');
      const terrain = await fetchTerrain({ lat: plan.city.lat, lon: plan.city.lon, proj: plan.proj });
      const city = await fetchCity({
        bbox: plan.cityBounds.bbox, tiles: routeTiles(plan), proj: plan.proj,
        onProgress: (f, msg) => setProgress(prog, 0.16 + 0.7 * f, msg),
      });
      map = { terrain, city };
      state.mapCache.set(key, map);
      reverseCity(plan.city.lat, plan.city.lon).then((n) => { state.cityName = n; sceneInfo(); });
    }

    setProgress(prog, 0.9, 'Construyendo la maqueta 3D…');
    await new Promise((r) => setTimeout(r, 30));
    if (state.scene) state.scene.dispose();
    const scene = new RunScene();
    let heading = Math.PI;
    if (map.terrain) heading = scene.addTerrain(map.terrain, plan.cityBounds);
    else scene.addGround(plan.cityBounds);
    scene.addCity(map.city, plan);
    computeCamera(plan, heading);
    scene.addRoutes(plan);
    state.scene = scene; state.plan = plan; state.map = map;

    setProgress(prog, 0.96, 'Componiendo la música…');
    state.audio = await renderAudio({ hitTimes: plan.hitTimes });

    setProgress(prog, 1, 'Listo');
    setTimeout(() => { prog.hidden = true; }, 800);
    $('placeholder').hidden = true;
    $('transport').hidden = false;
    $('step-export').hidden = false;
    $('download').hidden = true;
    $('stills-grid').hidden = true;
    sceneInfo();
    state.ready = true;
    seek(Math.min(9, T.yearEnd));
  } catch (err) {
    console.error(err);
    setProgress(prog, 0, '✗ ' + err.message);
  } finally {
    btn.disabled = false;
  }
}
$('build').onclick = build;

function sceneInfo() {
  const p = state.plan;
  if (!p) return;
  const inCity = p.routes.filter((r) => r.inCity && r.hasGps).length;
  const away = p.routes.filter((r) => !r.inCity && r.hasGps).length;
  const none = p.routes.filter((r) => !r.hasGps).length;
  const parts = [`${state.cityName ? state.cityName + ': ' : ''}${inCity} rutas sobre el mapa`];
  if (away) parts.push(`${away} en otras ciudades (suman al contador y aparecen en la esfera)`);
  if (none) parts.push(`${none} sin GPS (solo suman al contador)`);
  parts.push(`${fmtInt(state.scene.buildingCount || 0)} edificios de OpenStreetMap`);
  $('scene-info').textContent = parts.join(' · ') + '.';
}

// ---------- Cuadros ----------
function drawFrame(t) {
  const gl = state.scene.render(t);
  vctx.drawImage(gl, 0, 0, W, H);
  drawHUD(vctx, state.plan, t);
  return view;
}

function seek(t) {
  t = Math.max(0, Math.min(T.end, t));
  drawFrame(t);
  $('scrub').value = t;
  $('time').textContent = t.toFixed(1) + ' s';
  state.t = t;
}
$('scrub').oninput = (e) => { stop(); seek(+e.target.value); };

let actx = null, src = null, startedAt = 0;
function play() {
  if (!state.ready) return;
  actx = actx || new AudioContext();
  let from = state.t >= T.end - 0.05 ? 0 : state.t || 0;
  src = actx.createBufferSource();
  src.buffer = state.audio;
  src.connect(actx.destination);
  src.start(0, from);
  startedAt = actx.currentTime - from;
  state.playing = true;
  $('play').textContent = '❚❚';
  const tick = () => {
    if (!state.playing) return;
    const t = actx.currentTime - startedAt;
    if (t >= T.end) { seek(T.end); stop(); return; }
    seek(t);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function stop() {
  state.playing = false;
  if (src) { try { src.stop(); } catch { /* ya detenido */ } src = null; }
  $('play').textContent = '▶';
}
$('play').onclick = () => (state.playing ? stop() : play());

/** Tiempos de los 4 cuadros de aprobación: inicio, mitad, hito y esfera. */
export function stillTimes(plan) {
  const hit = plan.cards.find((c) => !c.goal) || plan.cards[0];
  return [
    ['Inicio', 1.5],
    ['Mitad', (T.introEnd + T.yearEnd) / 2],
    ['Hito', hit ? Math.min(hit.t0 + 0.9, hit.t1 - 0.5) : T.yearEnd + 1.5],
    ['Esfera', T.finalDrawEnd + 0.4],
  ];
}
state.stillTimes = () => stillTimes(state.plan);
state.still = (t) => { drawFrame(t); return view.toDataURL('image/png'); };

$('stills').onclick = () => {
  stop();
  const grid = $('stills-grid');
  grid.innerHTML = '';
  for (const [label, t] of stillTimes(state.plan)) {
    drawFrame(t);
    const fig = document.createElement('figure');
    const img = new Image();
    img.src = view.toDataURL('image/jpeg', 0.92);
    img.alt = label;
    const cap = document.createElement('figcaption');
    cap.textContent = `${label} · ${t.toFixed(1)} s`;
    fig.append(img, cap);
    grid.append(fig);
  }
  grid.hidden = false;
  grid.scrollIntoView({ behavior: 'smooth' });
  seek(state.t || 0);
};

// ---------- Exportación ----------
$('export').onclick = async () => {
  const btn = $('export'), prog = $('xprogress');
  stop();
  btn.disabled = true;
  $('download').hidden = true;
  try {
    if (!canExport()) throw new Error('Este navegador no puede codificar video. Usa Chrome o Edge en computadora.');
    const t0 = performance.now();
    const res = await exportMP4({
      frames: state.plan.frames, drawFrame, audioBuffer: state.audio,
      onProgress: (f, stage) => setProgress(prog, f, stage === 'audio' ? 'Codificando audio…' : `Renderizando cuadro ${Math.round(f * state.plan.frames)} de ${state.plan.frames}…`),
    });
    state.lastExport = res;
    const url = URL.createObjectURL(res.blob);
    const a = $('download');
    a.href = url;
    a.download = `resumen-run-${state.plan.year}.mp4`;
    a.textContent = `Descargar video (${(res.blob.size / 1048576).toFixed(1)} MB)`;
    a.hidden = false;
    prog.hidden = true;
    $('export-info').textContent = `Listo en ${((performance.now() - t0) / 1000).toFixed(0)} s · H.264${res.audioCodec ? ' + ' + res.audioCodec.toUpperCase() : ' (sin audio)'}.` +
      (res.audioCodec === 'opus' ? ' Tu navegador no codifica AAC; si Instagram rechaza el audio, conviértelo con: ffmpeg -i resumen.mp4 -c:v copy -c:a aac salida.mp4' : '');
  } catch (err) {
    console.error(err);
    setProgress(prog, 0, '✗ ' + err.message);
  } finally {
    btn.disabled = false;
    seek(state.t || 0);
  }
};
