// Utilidades geográficas: proyección local, distancias, simplificación.

const R = 6371008.8;
const RAD = Math.PI / 180;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Proyección equirectangular local en metros. x = este, z = sur (convención Three.js). */
export function makeProjection(lat0, lon0) {
  const kx = R * RAD * Math.cos(lat0 * RAD);
  const kz = R * RAD;
  return {
    lat0, lon0,
    toXZ(lat, lon) { return [(lon - lon0) * kx, -(lat - lat0) * kz]; },
    toLatLon(x, z) { return [lat0 - z / kz, lon0 + x / kx]; },
  };
}

export function trackDistance(points) {
  let d = 0;
  for (let i = 1; i < points.length; i++) {
    d += haversine(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
  }
  return d;
}

/** Desnivel positivo con histéresis (evita sumar ruido del GPS). */
export function elevationGain(points, threshold = 3) {
  let gain = 0, ref = null;
  for (const p of points) {
    const alt = p[2];
    if (alt == null || !isFinite(alt)) continue;
    if (ref == null) { ref = alt; continue; }
    if (alt - ref >= threshold) { gain += alt - ref; ref = alt; }
    else if (ref - alt >= threshold) { ref = alt; }
  }
  return gain;
}

/** Douglas-Peucker iterativo sobre puntos [x, z]. Devuelve los índices conservados. */
export function simplifyIdx(pts, tol) {
  const n = pts.length;
  if (n <= 2) return pts.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a][0], az = pts[a][1];
    const dx = pts[b][0] - ax, dz = pts[b][1] - az;
    const len2 = dx * dx + dz * dz;
    let best = -1, bestD = t2;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax, pz = pts[i][1] - az;
      let d;
      if (len2 === 0) d = px * px + pz * pz;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / len2));
        const qx = px - t * dx, qz = pz - t * dz;
        d = qx * qx + qz * qz;
      }
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Remuestrea una polilínea [x,z] a N puntos equidistantes en longitud de arco. */
export function resample(pts, n) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const total = cum[cum.length - 1];
  if (total === 0 || pts.length < 2) return Array.from({ length: n }, () => pts[0].slice());
  const out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const d = (k / (n - 1)) * total;
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const t = (d - cum[j]) / seg;
    out.push([
      pts[j][0] + (pts[j + 1][0] - pts[j][0]) * t,
      pts[j][1] + (pts[j + 1][1] - pts[j][1]) * t,
    ]);
  }
  return out;
}

export function hash01(n) {
  let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

export const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
