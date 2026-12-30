// Planifica el video: ciudad base, calendario de trazos, contadores, hitos y trayectoria de cámara.
// Todo es determinista: el cuadro N siempre se ve igual.

import { makeProjection, haversine, simplifyIdx, resample, hash01, clamp, lerp, smoothstep, easeInOut } from './geo.js';
import { localDate, actMonth } from './parsers.js';

export const FPS = 30;
export const W = 1080, H = 1920;
export const T = { introEnd: 2, yearEnd: 16, goalEnd: 19, finalDrawStart: 21.5, finalDrawEnd: 23, end: 25 };
export const SPHERE_R = 520;
export const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const CITY_RADIUS_M = 25000;
const ROUTE_Y = 9;

export const fmtInt = (n) => Math.round(n).toLocaleString('es-MX');
export function fmtDuration(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
export function fmtDate(a) {
  const d = localDate(a);
  return `${d.getUTCDate()} de ${MONTHS[d.getUTCMonth()].toLowerCase()}`;
}

function centroid(points) {
  let la = 0, lo = 0;
  for (const p of points) { la += p[0]; lo += p[1]; }
  return [la / points.length, lo / points.length];
}

/** Zona donde se concentra la mayor parte de los kilómetros: esa es "la ciudad". */
export function findCity(acts) {
  const withGps = acts.filter((a) => a.points.length >= 2);
  if (!withGps.length) return null;
  const cents = withGps.map((a) => ({ a, c: centroid(a.points) }));
  let best = null;
  for (const cand of cents) {
    let km = 0;
    for (const o of cents) {
      if (haversine(cand.c[0], cand.c[1], o.c[0], o.c[1]) < CITY_RADIUS_M) km += o.a.distance + 1;
    }
    if (!best || km > best.km) best = { km, c: cand.c };
  }
  let la = 0, lo = 0, w = 0;
  const inCity = new Set();
  for (const o of cents) {
    if (haversine(best.c[0], best.c[1], o.c[0], o.c[1]) < CITY_RADIUS_M) {
      const k = o.a.distance + 1;
      la += o.c[0] * k; lo += o.c[1] * k; w += k;
      inCity.add(o.a.id);
    }
  }
  return { lat: la / w, lon: lo / w, inCity };
}

/** Sugerencias de hitos calculadas con los datos (el usuario puede renombrarlas o quitarlas). */
export function suggestMilestones(acts) {
  const out = [];
  if (!acts.length) return out;
  const longest = acts.reduce((m, a) => (a.distance > m.distance ? a : m), acts[0]);
  out.push({ actId: longest.id, name: `Carrera más larga · ${(longest.distance / 1000).toFixed(1)} km`, value: fmtDuration(longest.duration) });
  for (const [km, label] of [[21097, 'Primer medio maratón'], [10000, 'Primeros 10 km']]) {
    const first = acts.find((a) => a.distance >= km * 0.995);
    if (first && !out.some((o) => o.actId === first.id)) {
      out.push({ actId: first.id, name: label, value: fmtDuration(first.duration) });
      break;
    }
  }
  return out;
}

export function buildPlan({ activities, year, goalKm, milestones = [] }) {
  const acts = [...activities].sort((a, b) => a.start - b.start);
  const city = findCity(acts);
  if (!city) throw new Error('Ninguna actividad seleccionada tiene ruta GPS; no hay nada que dibujar.');
  const proj = makeProjection(city.lat, city.lon);

  // ---- Geometría de rutas ----
  const routes = acts.map((a, i) => {
    const r = {
      act: a, index: i, inCity: city.inCity.has(a.id), hasGps: a.points.length >= 2,
      km: a.distance / 1000, hours: a.duration / 3600, gain: a.gain || 0, month: actMonth(a),
      t0: 0, t1: 0, isFinal: false, milestone: null,
    };
    if (r.hasGps) {
      // Las rutas fuera de la ciudad se proyectan respecto a su propio centro (solo se usan en la esfera).
      const p = r.inCity ? proj : makeProjection(...centroid(a.points));
      let xz = a.points.map((q) => p.toXZ(q[0], q[1]));
      xz = simplifyIdx(xz, 3).map((k) => xz[k]);
      const n = clamp(Math.round(a.distance / 12), 40, 700);
      r.xz = resample(xz, n);
      let cx = 0, cz = 0;
      for (const q of r.xz) { cx += q[0]; cz += q[1]; }
      cx /= r.xz.length; cz /= r.xz.length;
      let rad = 0;
      for (const q of r.xz) rad = Math.max(rad, Math.hypot(q[0] - cx, q[1] - cz));
      r.center = [cx, cz]; r.radius = rad;
    }
    return r;
  });

  const withGps = routes.filter((r) => r.hasGps);
  const finalRoute = withGps[withGps.length - 1];
  finalRoute.isFinal = true;

  for (const m of milestones) {
    const r = routes.find((x) => x.act.id === m.actId);
    if (r && m.name) r.milestone = { name: m.name, value: m.value || '' };
  }

  // ---- Calendario: enero a diciembre entre el segundo 2 y el 16 ----
  const monthKm = new Array(12).fill(0);
  const byMonth = Array.from({ length: 12 }, () => []);
  for (const r of routes) {
    if (r.isFinal) continue;
    monthKm[r.month] += r.km;
    byMonth[r.month].push(r);
  }
  const maxKm = Math.max(...monthKm, 1e-6);
  const weights = monthKm.map((km, m) => {
    if (!byMonth[m].length) return 0.32;
    return 0.5 + 0.6 * (km / maxKm) + 0.4 * byMonth[m].filter((r) => r.milestone).length;
  });
  const wSum = weights.reduce((a, b) => a + b, 0);
  const span = T.yearEnd - T.introEnd;
  const monthStart = [];
  let acc = T.introEnd;
  for (let m = 0; m < 12; m++) { monthStart.push(acc); acc += (weights[m] / wSum) * span; }
  monthStart.push(T.yearEnd);

  for (let m = 0; m < 12; m++) {
    const list = byMonth[m];
    if (!list.length) continue;
    const a = monthStart[m], len = monthStart[m + 1] - a;
    const ws = list.map((r) => Math.sqrt(Math.max(r.km, 0.3)) * (r.milestone ? 1.8 : 1));
    const s = ws.reduce((x, y) => x + y, 0);
    let t = a + len * 0.04;
    list.forEach((r, i) => {
      const slot = (ws[i] / s) * len * 0.9;
      r.t0 = t;
      // En un hito el trazo ocupa el 60 % de su turno; el resto es una pausa para leer la tarjeta.
      r.hold = r.milestone ? slot * 0.4 : 0;
      r.t1 = Math.min(t + Math.max(slot - r.hold, 0.45), T.yearEnd);
      t += slot;
    });
  }
  finalRoute.t0 = T.finalDrawStart;
  finalRoute.t1 = T.finalDrawEnd;
  finalRoute.month = actMonth(finalRoute.act);

  // ---- Totales ----
  const totals = {
    km: routes.reduce((s, r) => s + r.km, 0),
    runs: routes.length,
    hours: routes.reduce((s, r) => s + r.hours, 0),
    gain: routes.reduce((s, r) => s + r.gain, 0),
  };

  // ---- Meta ----
  let cum = 0, goalRoute = null;
  for (const r of routes) {
    cum += r.km;
    if (goalKm > 0 && cum >= goalKm) { goalRoute = r; break; }
  }
  const goal = { km: goalKm, reached: !!goalRoute, route: goalRoute, date: goalRoute ? fmtDate(goalRoute.act) : null };

  // ---- Tarjetas (hitos y meta) ----
  const cards = [];
  for (const r of routes) {
    if (!r.milestone) continue;
    const at = r.t1;
    cards.push({ t0: at - 0.25, t1: at + 1.55, hit: at, title: r.milestone.name, value: r.milestone.value });
  }
  if (goalKm > 0) {
    if (goal.reached) {
      const late = goalRoute.isFinal;
      cards.push({
        t0: late ? T.finalDrawEnd : T.yearEnd + 0.9, t1: late ? T.end - 0.7 : T.goalEnd - 0.2,
        hit: late ? T.finalDrawEnd : T.yearEnd + 1.05, title: 'Meta cumplida', value: goal.date, goal: true,
      });
    } else {
      cards.push({
        t0: T.yearEnd + 0.9, t1: T.goalEnd - 0.2, hit: null,
        title: `Meta ${year} · ${fmtInt(goalKm)} km`,
        value: `${fmtInt(totals.km)} km · ${Math.round((totals.km / goalKm) * 100)} %`, goal: true,
      });
    }
  }
  cards.sort((a, b) => a.t0 - b.t0);
  // Evita que dos tarjetas se encimen.
  for (let i = 1; i < cards.length; i++) {
    if (cards[i].t0 < cards[i - 1].t1 + 0.1) cards[i - 1].t1 = Math.max(cards[i - 1].t0 + 0.6, cards[i].t0 - 0.1);
  }

  const plan = {
    year, proj, city, routes, finalRoute, totals, goal, cards, monthStart,
    duration: T.end, frames: Math.round(T.end * FPS),
    hitTimes: cards.filter((c) => c.hit != null).map((c) => c.hit),
  };
  plan.cityBounds = cityBounds(plan);
  return plan;
}

function cityBounds(plan) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const r of plan.routes) {
    if (!r.inCity || !r.hasGps) continue;
    for (const q of r.xz) {
      if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0];
      if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1];
    }
  }
  const M = 1600;
  x0 -= M; x1 += M; z0 -= M; z1 += M;
  const [n, w] = plan.proj.toLatLon(x0, z0);
  const [s, e] = plan.proj.toLatLon(x1, z1);
  return {
    x0, x1, z0, z1, bbox: { s, w, n, e },
    cx: (x0 + x1) / 2, cz: (z0 + z1) / 2,
    radius: Math.hypot(x1 - x0, z1 - z0) / 2,
  };
}

/** Teselas (~1.3 km) a menos de ~400 m de alguna ruta: ahí se descargan edificios y calles menores. */
export function routeTiles(plan, size = 0.012, pad = 400) {
  const set = new Map();
  const add = (x, z) => {
    const [lat, lon] = plan.proj.toLatLon(x, z);
    const i = Math.floor(lon / size), j = Math.floor(lat / size);
    const k = i + ':' + j;
    if (!set.has(k)) set.set(k, { s: j * size, n: (j + 1) * size, w: i * size, e: (i + 1) * size });
  };
  for (const r of plan.routes) {
    if (!r.inCity || !r.hasGps) continue;
    for (let k = 0; k < r.xz.length; k += 3) {
      const [x, z] = r.xz[k];
      add(x, z); add(x + pad, z); add(x - pad, z); add(x, z + pad); add(x, z - pad);
    }
  }
  return [...set.values()];
}

// ---------- Estado en el tiempo ----------

export const routeProgress = (r, t) => clamp((t - r.t0) / (r.t1 - r.t0), 0, 1);

export function counters(plan, t) {
  let km = 0, runs = 0, hours = 0, gain = 0;
  for (const r of plan.routes) {
    if (t < r.t0) continue;
    const p = routeProgress(r, t);
    km += r.km * p; hours += r.hours * p; gain += r.gain * p; runs++;
  }
  if (t >= T.finalDrawEnd) return { ...plan.totals };
  return { km, runs, hours, gain };
}

export function monthAt(plan, t) {
  if (t >= T.finalDrawStart - 0.4) return plan.finalRoute.month;
  if (t >= T.yearEnd) return 11;
  let m = 0;
  for (let i = 0; i < 12; i++) if (t >= plan.monthStart[i]) m = i;
  return m;
}

// ---------- Cámara ----------

function smoothBoth(arr, tau) {
  const a = 1 - Math.exp(-1 / (tau * FPS));
  const n = arr.length;
  for (let pass = 0; pass < 2; pass++) {
    let v = arr[0];
    for (let i = 0; i < n; i++) { v += (arr[i] - v) * a; arr[i] = v; }
    v = arr[n - 1];
    for (let i = n - 1; i >= 0; i--) { v += (arr[i] - v) * a; arr[i] = v; }
  }
}

/**
 * Vuelo de dron continuo. Se calcula por adelantado para todos los cuadros y se suaviza
 * en ambos sentidos, así no hay tirones ni cortes.
 * @param heading0 rumbo inicial (rad) hacia donde mira la cámara; idealmente hacia las montañas.
 */
export function computeCamera(plan, heading0 = Math.PI) {
  const n = plan.frames + 1;
  const fx = new Float32Array(n), fz = new Float32Array(n), rad = new Float32Array(n);
  const cityRoutes = plan.routes.filter((r) => r.inCity && r.hasGps && !r.isFinal).sort((a, b) => a.t0 - b.t0);
  const fallback = plan.routes.find((r) => r.inCity && r.hasGps);
  let cur = cityRoutes[0] || fallback;
  let lx = cur.center[0], lz = cur.center[1], lr = cur.radius;
  for (let i = 0; i < n; i++) {
    const t = i / FPS;
    let wx = 0, wz = 0, w = 0;
    for (const r of cityRoutes) {
      if (t < r.t0 - 0.2 || t > r.t1 + 0.1 + (r.hold || 0)) continue;
      const p = routeProgress(r, t);
      const k = Math.min(r.xz.length - 1, Math.floor(p * (r.xz.length - 1)));
      const head = r.xz[k];
      const weight = Math.sqrt(r.km + 0.2);
      wx += (r.center[0] * 0.75 + head[0] * 0.25) * weight;
      wz += (r.center[1] * 0.75 + head[1] * 0.25) * weight;
      w += weight;
    }
    if (w > 0) {
      lx = wx / w; lz = wz / w; lr = 0;
      // El encuadre debe contener completas todas las rutas activas.
      for (const r of cityRoutes) {
        if (t < r.t0 - 0.2 || t > r.t1 + 0.1 + (r.hold || 0)) continue;
        lr = Math.max(lr, Math.hypot(r.center[0] - lx, r.center[1] - lz) + r.radius);
      }
    }
    fx[i] = lx; fz[i] = lz; rad[i] = lr;
  }
  smoothBoth(fx, 0.5); smoothBoth(fz, 0.5); smoothBoth(rad, 0.9);

  const cam = new Float32Array(n * 6); // posición xyz + objetivo xyz
  const iEnd = Math.round(T.goalEnd * FPS);
  const sphereCenter = [fx[iEnd], 1500, fz[iEnd]];
  for (let i = 0; i < n; i++) {
    const t = i / FPS;
    const intro = 1 - smoothstep(0, 3.2, t);
    const turn = easeInOut(clamp(t / T.goalEnd, 0, 1));
    const heading = heading0 - 0.55 + 1.1 * turn + 0.06 * Math.sin(t * 0.7);
    const pitch = (20 + 9 * intro) * Math.PI / 180;
    const dist = clamp(rad[i] * 3.3 + 500, 1500, 12000) * (1 + 0.6 * intro);
    const dx = Math.sin(heading), dz = -Math.cos(heading); // rumbo 0 = norte (-z)
    let px = fx[i] - dx * dist * Math.cos(pitch);
    let py = dist * Math.sin(pitch);
    let pz = fz[i] - dz * dist * Math.cos(pitch);
    let tx = fx[i], ty = 0, tz = fz[i];
    if (t > T.goalEnd) {
      // Transición hacia la esfera.
      const e = easeInOut(clamp((t - T.goalEnd) / 2.6, 0, 1));
      const D = SPHERE_R * 5.2;
      const sp = 0.1;
      const qx = sphereCenter[0] - dx * D * Math.cos(sp);
      const qy = sphereCenter[1] + D * Math.sin(sp);
      const qz = sphereCenter[2] - dz * D * Math.cos(sp);
      px = lerp(px, qx, e); py = lerp(py, qy, e); pz = lerp(pz, qz, e);
      tx = lerp(tx, sphereCenter[0], e); ty = lerp(ty, sphereCenter[1], e); tz = lerp(tz, sphereCenter[2], e);
    }
    cam.set([px, py, pz, tx, ty, tz], i * 6);
  }
  plan.camera = cam;
  plan.sphereCenter = sphereCenter;
  return cam;
}

export function cameraAt(plan, t) {
  const f = clamp(t * FPS, 0, plan.frames);
  const i = Math.min(plan.frames - 1, Math.floor(f)), u = f - i;
  const c = plan.camera, o = i * 6;
  const out = new Array(6);
  for (let k = 0; k < 6; k++) out[k] = c[o + k] + (c[o + 6 + k] - c[o + k]) * u;
  return out;
}

/** Posición de cada ruta sobre la esfera: su forma real, envuelta y orientada al azar (determinista). */
export function spherePoints(r) {
  const n = r.xz.length;
  const out = new Float32Array(n * 3);
  const ext = Math.max(r.radius, 50);
  // Cuanto más larga la carrera, más vueltas da el hilo.
  const angle = clamp((r.km / 5) * 1.3, 0.9, 5.5) / ext;
  const s = r.index * 7 + 3;
  const a1 = hash01(s) * Math.PI * 2, a2 = Math.acos(2 * hash01(s + 1) - 1), a3 = hash01(s + 2) * Math.PI * 2;
  const c1 = Math.cos(a1), s1 = Math.sin(a1), c2 = Math.cos(a2), s2 = Math.sin(a2), c3 = Math.cos(a3), s3 = Math.sin(a3);
  for (let i = 0; i < n; i++) {
    const lon = (r.xz[i][0] - r.center[0]) * angle;
    const lat = (r.xz[i][1] - r.center[1]) * angle;
    let x = Math.cos(lat) * Math.cos(lon), y = Math.sin(lat), z = Math.cos(lat) * Math.sin(lon);
    // rotación Z(a3) · X(a2) · Y(a1)
    let t = x * c1 + z * s1; z = -x * s1 + z * c1; x = t;
    t = y * c2 - z * s2; z = y * s2 + z * c2; y = t;
    t = x * c3 - y * s3; y = x * s3 + y * c3; x = t;
    out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z;
  }
  return out;
}

export { ROUTE_Y };
