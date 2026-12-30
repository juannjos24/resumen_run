// Escena Three.js: maqueta nocturna de la ciudad, montañas con curvas de nivel, rutas de luz y esfera final.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { contourSegments } from './osm.js';
import { hash01, clamp, lerp, smoothstep, easeInOut } from './geo.js';
import { W, H, T, SPHERE_R, ROUTE_Y, routeProgress, cameraAt, spherePoints } from './plan.js';

const BG = 0x0a0f12;
const AMBER = 0xf0a040;
const FOG = 0.000015;
const EXAG = 2.2;          // exageración vertical del relieve lejano
const MAX_BUILDINGS = 70000;

export class RunScene {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W; this.canvas.height = H;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(W, H, false);
    this.renderer.setClearColor(BG, 1);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(BG);
    this.scene.fog = new THREE.FogExp2(BG, FOG);
    this.camera = new THREE.PerspectiveCamera(56, W / H, 20, 320000);

    this.composer = new EffectComposer(this.renderer);
    this.composer.setPixelRatio(1);
    this.composer.setSize(W, H);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(W, H), 0.7, 0.32, 0.5);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.fadeMats = [];   // [material, opacidadBase, necesitaLuces]
    this.cityUniforms = { uOn: { value: 0 }, uFade: { value: 1 }, uBg: { value: new THREE.Color(BG) } };
    this.routeLines = [];
    this.city = new THREE.Group();
    this.scene.add(this.city);
  }

  // ---------- Relieve ----------
  addTerrain(terrain, bounds) {
    const { n, xs, zs, elev } = terrain;
    // Altitud base de la ciudad: mediana alrededor del centro.
    const near = [];
    for (let j = 0; j < n; j += 2) for (let i = 0; i < n; i += 2) {
      if (Math.hypot(xs[i] - bounds.cx, zs[j] - bounds.cz) < bounds.radius) near.push(elev[j * n + i]);
    }
    near.sort((a, b) => a - b);
    const base = near.length ? near[near.length >> 1] : 0;
    const flatR = bounds.radius + 1200;
    const height = (e, x, z) => {
      const f = smoothstep(flatR, flatR + 9000, Math.hypot(x - bounds.cx, z - bounds.cz));
      return Math.max(e - base, -40) * f * EXAG;
    };

    const step = 2, m = Math.floor((n - 1) / step) + 1;
    const pos = new Float32Array(m * m * 3);
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      const x = xs[i * step], z = zs[j * step];
      pos.set([x, height(elev[j * step * n + i * step], x, z) - 3, z], (j * m + i) * 3);
    }
    const idx = new Uint32Array((m - 1) * (m - 1) * 6);
    let k = 0;
    for (let j = 0; j < m - 1; j++) for (let i = 0; i < m - 1; i++) {
      const a = j * m + i, b = a + 1, c = a + m, d = c + 1;
      idx.set([a, c, b, b, c, d], k); k += 6;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.MeshBasicMaterial({ color: 0x0b1115, side: THREE.DoubleSide, transparent: true });
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 0;
    this.city.add(mesh);
    this.fadeMats.push([mat, 1, false]);

    const seg = contourSegments(terrain, (L, x, z) => height(L, x, z) + 6, { interval: 100, minLevel: base + 80 });
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(seg, 3));
    const cm = new THREE.LineBasicMaterial({ color: 0x9db2c6, transparent: true, opacity: 0.6, depthWrite: false });
    const lines = new THREE.LineSegments(cg, cm);
    lines.renderOrder = 1;
    this.city.add(lines);
    this.fadeMats.push([cm, 0.6, false]);

    // Rumbo hacia el relieve más alto en un radio de 60 km: hacia allá mira la cámara.
    let best = -Infinity, bx = 0, bz = -1;
    for (let j = 0; j < n; j += 4) for (let i = 0; i < n; i += 4) {
      const dx = xs[i] - bounds.cx, dz = zs[j] - bounds.cz;
      const d = Math.hypot(dx, dz);
      if (d < flatR + 6000 || d > 45000) continue;
      const score = (elev[j * n + i] - base) / d; // altura angular: lo que más se ve en el horizonte
      if (score > best) { best = score; bx = dx; bz = dz; }
    }
    this.mountainHeading = Math.atan2(bx, -bz);
    return this.mountainHeading;
  }

  addGround(bounds) {
    const g = new THREE.CircleGeometry(400000, 48);
    g.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0x0b1115, transparent: true });
    const mesh = new THREE.Mesh(g, mat);
    mesh.position.set(bounds.cx, -3, bounds.cz);
    this.city.add(mesh);
    this.fadeMats.push([mat, 1, false]);
  }

  // ---------- Ciudad ----------
  addCity(data, plan) {
    this._addFlat(data.greens, 0x0c2317, 0.3, 2);
    this._addFlat(data.water, 0x0a2a4a, 0.45, 3);
    this._addWaterLines(data.waterLines);
    this._addRoads(data.roads);
    this._addLamps(data, plan);
    this._addBuildings(data.buildings, plan);
  }

  _addFlat(polys, color, y, order) {
    const pos = [], idx = [];
    for (const ring of polys) {
      const pts = ring.slice(0, -1).map((p) => new THREE.Vector2(p[0], p[1]));
      if (pts.length < 3) continue;
      let tris;
      try { tris = THREE.ShapeUtils.triangulateShape(pts, []); } catch { continue; }
      const o = pos.length / 3;
      for (const p of pts) pos.push(p.x, y, p.y);
      for (const t of tris) idx.push(o + t[0], o + t[1], o + t[2]);
    }
    if (!idx.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, depthWrite: false });
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = order;
    this.city.add(mesh);
    this.fadeMats.push([mat, 1, false]);
  }

  _segments(list, y) {
    const pos = [];
    for (const pts of list) {
      for (let i = 0; i < pts.length - 1; i++) pos.push(pts[i][0], y, pts[i][1], pts[i + 1][0], y, pts[i + 1][1]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return g;
  }

  _addWaterLines(lines) {
    if (!lines.length) return;
    const mat = new THREE.LineBasicMaterial({ color: 0x12406e, transparent: true, depthWrite: false });
    const l = new THREE.LineSegments(this._segments(lines, 0.5), mat);
    l.renderOrder = 3;
    this.city.add(l);
    this.fadeMats.push([mat, 1, false]);
  }

  _addRoads(roads) {
    const styles = [
      { color: 0x7d7468, opacity: 0.95 },  // vías rápidas y avenidas principales
      { color: 0x565451, opacity: 0.85 },  // avenidas secundarias
      { color: 0x30353a, opacity: 0.9 },   // calles
      { color: 0x243038, opacity: 0.8 },   // andadores y senderos
    ];
    styles.forEach((s, cls) => {
      const list = roads.filter((r) => r.cls === cls).map((r) => r.pts);
      if (!list.length) return;
      const mat = new THREE.LineBasicMaterial({ color: s.color, transparent: true, opacity: s.opacity, depthWrite: false });
      const l = new THREE.LineSegments(this._segments(list, 0.8), mat);
      l.renderOrder = 4;
      this.city.add(l);
      this.fadeMats.push([mat, s.opacity, true]);
    });
  }

  _addLamps(data, plan) {
    const pos = [], rnd = [];
    const along = (pts, spacing, seed) => {
      let carry = spacing * hash01(seed);
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0], az = pts[i][1];
        const dx = pts[i + 1][0] - ax, dz = pts[i + 1][1] - az;
        const len = Math.hypot(dx, dz);
        let d = carry;
        while (d < len) {
          pos.push(ax + (dx * d) / len, 7, az + (dz * d) / len);
          rnd.push(hash01(pos.length + seed));
          d += spacing;
        }
        carry = d - len;
      }
    };
    data.roads.forEach((r, i) => {
      if (r.cls === 0) along(r.pts, 38, i);
      else if (r.cls === 1) along(r.pts, 55, i);
    });
    data.water.forEach((ring, i) => along(ring, 60, i + 9999));
    if (!pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aRand', new THREE.Float32BufferAttribute(rnd, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...this.cityUniforms, uScale: { value: H } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float aRand; uniform float uOn; uniform float uScale;
        varying float vA;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float d = -mv.z;
          gl_PointSize = clamp(uScale * 16.0 / d, 1.6, 9.0);
          float on = smoothstep(aRand * 0.8, aRand * 0.8 + 0.2, uOn);
          vA = on * (0.55 + 0.45 * fract(aRand * 7.31)) * exp(-pow(d * 0.000045, 2.0));
        }`,
      fragmentShader: `
        uniform float uFade; varying float vA;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.0, r);
          gl_FragColor = vec4(vec3(1.0, 0.72, 0.38) * a * a * vA * uFade * 0.9, 1.0);
        }`,
    });
    const p = new THREE.Points(g, mat);
    p.frustumCulled = false;
    p.renderOrder = 6;
    this.city.add(p);
  }

  _addBuildings(buildings, plan) {
    if (!buildings.length) return;
    // Si hay demasiados, se conservan los más cercanos a las rutas.
    if (buildings.length > MAX_BUILDINGS) {
      const cell = 150, grid = new Set();
      for (const r of plan.routes) {
        if (!r.inCity || !r.hasGps) continue;
        for (const q of r.xz) grid.add(Math.floor(q[0] / cell) + ':' + Math.floor(q[1] / cell));
      }
      const score = (b) => {
        const i = Math.floor(b.ring[0][0] / cell), j = Math.floor(b.ring[0][1] / cell);
        for (let d = 0; d < 8; d++) {
          for (let a = -d; a <= d; a++) {
            if (grid.has((i + a) + ':' + (j - d)) || grid.has((i + a) + ':' + (j + d)) ||
                grid.has((i - d) + ':' + (j + a)) || grid.has((i + d) + ':' + (j + a))) return d;
          }
        }
        return 9;
      };
      buildings = buildings.map((b) => [score(b) - Math.min(b.h, 120) / 120, b]).sort((a, b) => a[0] - b[0]).slice(0, MAX_BUILDINGS).map((x) => x[1]);
    }

    const pos = [], nor = [], uv = [], rnd = [], idx = [];
    for (const b of buildings) {
      let ring = b.ring.slice(0, -1);
      if (ring.length < 3) continue;
      let area = 0;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        area += p[0] * q[1] - q[0] * p[1];
      }
      if (area > 0) ring = ring.reverse(); // sentido uniforme: normales hacia afuera
      const r = hash01(b.id);
      const h = b.h;
      let u = 0;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        const dx = q[0] - p[0], dz = q[1] - p[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        const nx = -dz / len, nz = dx / len;
        const o = pos.length / 3;
        pos.push(p[0], 0, p[1], q[0], 0, q[1], q[0], h, q[1], p[0], h, p[1]);
        nor.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
        uv.push(u, 0, u + len, 0, u + len, h, u, h);
        rnd.push(r, r, r, r);
        idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
        u += len;
      }
      const pts = ring.map((p) => new THREE.Vector2(p[0], p[1]));
      let tris;
      try { tris = THREE.ShapeUtils.triangulateShape(pts, []); } catch { continue; }
      const o = pos.length / 3;
      for (const p of pts) { pos.push(p.x, h, p.y); nor.push(0, 1, 0); uv.push(0, 0); rnd.push(r); }
      for (const t of tris) idx.push(o + t[0], o + t[1], o + t[2]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aRand', new THREE.Float32BufferAttribute(rnd, 1));
    g.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.cityUniforms,
      side: THREE.DoubleSide,
      vertexShader: `
        attribute float aRand;
        varying vec3 vN; varying vec2 vUv; varying float vRand; varying float vDist; varying float vY;
        void main() {
          vN = normal; vUv = uv; vRand = aRand; vY = position.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uOn; uniform float uFade; uniform vec3 uBg;
        varying vec3 vN; varying vec2 vUv; varying float vRand; varying float vDist; varying float vY;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main() {
          vec3 col;
          if (vN.y > 0.5) {
            col = vec3(0.040, 0.043, 0.048);                    // azotea
          } else {
            float shade = 0.55 + 0.45 * abs(dot(normalize(vN), normalize(vec3(0.55, 0.0, 0.83))));
            col = vec3(0.024, 0.026, 0.030) * shade;             // muro gris carbón
            col *= 0.75 + 0.25 * smoothstep(0.0, 14.0, vY);
            // ventanitas: retícula de 3.4 m x 3.2 m, encendidas al azar
            vec2 g = vUv / vec2(3.4, 3.2);
            vec2 cell = floor(g), f = fract(g);
            float px = fwidth(g.x) + fwidth(g.y);
            float inside = step(0.22, f.x) * step(f.x, 0.72) * step(0.28, f.y) * step(f.y, 0.74);
            float r = hash(cell + vRand * 61.0);
            float lit = step(0.80, r);
            float tOn = fract(vRand * 13.7 + r * 0.37);
            lit *= smoothstep(tOn * 0.85, tOn * 0.85 + 0.15, uOn);
            float detail = mix(inside * lit, 0.05 * smoothstep(0.0, 0.6, uOn), clamp(px * 1.6, 0.0, 1.0));  // a lo lejos, brillo promedio
            vec3 warm = mix(vec3(1.0, 0.74, 0.42), vec3(0.95, 0.86, 0.7), fract(r * 9.1));
            col += warm * detail * (0.55 + 0.6 * fract(r * 5.3));
          }
          col *= 0.35 + 0.65 * uOn;
          float fog = exp(-pow(vDist * 0.000015, 2.0));
          col = mix(uBg, col, fog * uFade);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 5;
    mesh.frustumCulled = false;
    this.city.add(mesh);
    this.buildingCount = buildings.length;
  }

  // ---------- Rutas ----------
  addRoutes(plan) {
    this.plan = plan;
    const res = new THREE.Vector2(W, H);
    const C = plan.sphereCenter;
    for (const r of plan.routes) {
      if (!r.hasGps) continue;
      const n = r.xz.length;
      const map = new Float32Array(n * 3);
      const sph = spherePoints(r);
      for (let i = 0; i < n; i++) {
        if (r.inCity) map.set([r.xz[i][0], ROUTE_Y, r.xz[i][1]], i * 3);
        else map.set([C[0] + sph[i * 3] * SPHERE_R * 5, C[1] + sph[i * 3 + 1] * SPHERE_R * 5, C[2] + sph[i * 3 + 2] * SPHERE_R * 5], i * 3);
      }
      const geo = new LineGeometry();
      geo.setPositions(segPositions(map, n));
      const mat = new LineMaterial({
        color: AMBER, linewidth: 3, transparent: true, opacity: 0, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending, resolution: res,
      });
      const line = new Line2(geo, mat);
      line.frustumCulled = false;
      line.renderOrder = 10;
      line.visible = false;
      this.scene.add(line);
      this.routeLines.push({ r, line, geo, mat, map, sph, n, delay: 0.55 * hash01(r.index * 13 + 5), state: 'map' });
    }
    // Puntas de luz (una por trazo activo).
    const tex = glowTexture();
    this.heads = [];
    for (let i = 0; i < 8; i++) {
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: AMBER, transparent: true, depthTest: false, blending: THREE.AdditiveBlending, sizeAttenuation: false }));
      const core = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0xffffff, transparent: true, depthTest: false, blending: THREE.AdditiveBlending, sizeAttenuation: false }));
      halo.scale.setScalar(0.075); core.scale.setScalar(0.028);
      halo.renderOrder = 11; core.renderOrder = 12;
      halo.visible = core.visible = false;
      this.scene.add(halo, core);
      this.heads.push({ halo, core });
    }
  }

  // ---------- Cuadro ----------
  update(t) {
    const plan = this.plan;
    const on = smoothstep(0.15, T.introEnd + 0.4, t);
    const fade = 1 - smoothstep(T.goalEnd, T.goalEnd + 1.5, t);
    this.cityUniforms.uOn.value = on;
    this.cityUniforms.uFade.value = fade;
    for (const [mat, base, lit] of this.fadeMats) mat.opacity = base * fade * (lit ? 0.25 + 0.75 * on : 1);
    this.city.visible = fade > 0.001;
    this.scene.fog.density = FOG * (fade > 0.001 ? 1 : 0);

    const c = cameraAt(plan, t);
    this.camera.position.set(c[0], c[1], c[2]);
    this.camera.lookAt(c[3], c[4], c[5]);
    // En la esfera el encuadre sube: el tercio inferior queda libre para el texto.
    this.camera.setViewOffset(W, H, 0, H * 0.16 * smoothstep(T.goalEnd, T.goalEnd + 2.6, t), W, H);

    const inSphere = t > T.goalEnd;
    const rot = 0.42 * Math.max(0, t - T.goalEnd);
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const C = plan.sphereCenter;
    let headI = 0;
    const tmp = [0, 0, 0];

    const posAt = (L, i, e, out) => {
      const sx = L.sph[i * 3], sy = L.sph[i * 3 + 1], sz = L.sph[i * 3 + 2];
      const wx = C[0] + (sx * cr + sz * sr) * SPHERE_R;
      const wy = C[1] + sy * SPHERE_R;
      const wz = C[2] + (-sx * sr + sz * cr) * SPHERE_R;
      if (e >= 1) { out[0] = wx; out[1] = wy; out[2] = wz; return; }
      const lift = Math.sin(Math.PI * e) * 260;
      out[0] = lerp(L.map[i * 3], wx, e);
      out[1] = lerp(L.map[i * 3 + 1], wy, e) + lift;
      out[2] = lerp(L.map[i * 3 + 2], wz, e);
    };

    for (const L of this.routeLines) {
      const r = L.r;
      const segs = L.n - 1;
      if (!inSphere) {
        if (L.state !== 'map') { writeSegs(L, (i, out) => { out[0] = L.map[i * 3]; out[1] = L.map[i * 3 + 1]; out[2] = L.map[i * 3 + 2]; }); L.state = 'map'; }
        if (r.isFinal || !r.inCity || t < r.t0) { L.line.visible = false; continue; }
        const p = routeProgress(r, t);
        const done = smoothstep(r.t1, r.t1 + 0.7, t);
        L.line.visible = true;
        L.geo.instanceCount = Math.max(1, Math.round(p * segs));
        L.mat.opacity = lerp(1.0, 0.3, done);
        L.mat.linewidth = lerp(4.6, 2.4, done);
        if (p < 1 && headI < this.heads.length) {
          const f = p * segs, i = Math.min(segs - 1, Math.floor(f)), u = f - i;
          this._head(headI++, lerp(L.map[i * 3], L.map[i * 3 + 3], u), ROUTE_Y, lerp(L.map[i * 3 + 2], L.map[i * 3 + 5], u), 1);
        }
        continue;
      }
      // Fase de esfera.
      const e = easeInOut(clamp((t - T.goalEnd - L.delay) / 2.0, 0, 1));
      writeSegs(L, (i, out) => posAt(L, i, e, out));
      L.state = 'sphere';
      if (r.isFinal) {
        const p = routeProgress(r, t);
        L.line.visible = t >= r.t0;
        L.geo.instanceCount = Math.max(1, Math.round(p * segs));
        const done = smoothstep(r.t1, r.t1 + 0.8, t);
        L.mat.opacity = lerp(1.0, 0.6, done);
        L.mat.linewidth = lerp(3.8, 2.2, done);
        if (t >= r.t0 && p < 1 && headI < this.heads.length) {
          const f = p * segs, i = Math.min(segs - 1, Math.floor(f));
          posAt(L, i, 1, tmp);
          this._head(headI++, tmp[0], tmp[1], tmp[2], 1.2);
        }
      } else {
        L.line.visible = true;
        L.geo.instanceCount = segs;
        const appear = r.inCity ? 1 : e;
        L.mat.opacity = lerp(0.3, 0.2, e) * appear;
        L.mat.linewidth = lerp(2.4, 1.5, e);
      }
    }
    for (let i = headI; i < this.heads.length; i++) this.heads[i].halo.visible = this.heads[i].core.visible = false;
    this.bloom.strength = lerp(0.7, 0.6, smoothstep(T.goalEnd, T.goalEnd + 2.5, t));
  }

  _head(i, x, y, z, k) {
    const h = this.heads[i];
    h.halo.visible = h.core.visible = true;
    h.halo.position.set(x, y, z); h.core.position.set(x, y, z);
    h.halo.scale.setScalar(0.075 * k); h.core.scale.setScalar(0.028 * k);
  }

  render(t) {
    this.update(t);
    this.composer.render();
    return this.canvas;
  }

  dispose() {
    this.scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    this.renderer.dispose();
  }
}

function segPositions(pts, n) {
  // LineGeometry espera la polilínea completa [x,y,z,...]
  return Array.from(pts.subarray(0, n * 3));
}

const _a = [0, 0, 0], _b = [0, 0, 0];
function writeSegs(L, fn) {
  const buf = L.geo.attributes.instanceStart.data;
  const arr = buf.array;
  fn(0, _a);
  for (let i = 0; i < L.n - 1; i++) {
    fn(i + 1, _b);
    const o = i * 6;
    arr[o] = _a[0]; arr[o + 1] = _a[1]; arr[o + 2] = _a[2];
    arr[o + 3] = _b[0]; arr[o + 4] = _b[1]; arr[o + 5] = _b[2];
    _a[0] = _b[0]; _a[1] = _b[1]; _a[2] = _b[2];
  }
  buf.needsUpdate = true;
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  // El brillo va en el color (no en el alfa): con mezcla aditiva el borde siempre se desvanece a negro.
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgb(255,255,255)');
  g.addColorStop(0.25, 'rgb(140,140,140)');
  g.addColorStop(0.6, 'rgb(26,26,26)');
  g.addColorStop(1, 'rgb(0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  return t;
}
