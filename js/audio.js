// Música ambiental generada por código (sintetizada aquí mismo: sin samples ni derechos de terceros).
// Crece hasta la esfera y marca un golpe sutil en cada hito.

import { T } from './plan.js';

const SR = 48000;
const NOTE = (n) => 440 * Math.pow(2, (n - 69) / 12);

function impulse(ctx, seconds, decay) {
  const len = Math.floor(SR * seconds);
  const buf = ctx.createBuffer(2, len, SR);
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = rnd() * Math.pow(1 - i / len, decay);
  }
  return buf;
}

function noiseBuffer(ctx, seconds) {
  const buf = ctx.createBuffer(1, Math.floor(SR * seconds), SR);
  const d = buf.getChannelData(0);
  let seed = 987654321;
  for (let i = 0; i < d.length; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; d[i] = (seed / 4294967296) * 2 - 1; }
  return buf;
}

export async function renderAudio({ duration = T.end, hitTimes = [] } = {}) {
  const ctx = new OfflineAudioContext(2, Math.ceil(SR * duration), SR);
  const peak = T.goalEnd + 2.2; // la esfera termina de formarse

  const master = ctx.createGain();
  master.gain.setValueAtTime(0, 0);
  master.gain.linearRampToValueAtTime(0.9, 1.6);
  master.gain.setValueAtTime(0.9, duration - 1.3);
  master.gain.linearRampToValueAtTime(0, duration - 0.05);
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14; comp.ratio.value = 3; comp.attack.value = 0.02; comp.release.value = 0.3;
  master.connect(comp).connect(ctx.destination);

  const reverb = ctx.createConvolver();
  reverb.buffer = impulse(ctx, 3.2, 2.6);
  const wet = ctx.createGain(); wet.gain.value = 0.34;
  reverb.connect(wet).connect(master);
  const bus = ctx.createGain();
  bus.connect(master); bus.connect(reverb);

  // --- Colchón armónico (La menor con novena), filtro que se abre poco a poco ---
  const padFilter = ctx.createBiquadFilter();
  padFilter.type = 'lowpass'; padFilter.Q.value = 0.7;
  padFilter.frequency.setValueAtTime(260, 0);
  padFilter.frequency.exponentialRampToValueAtTime(900, T.yearEnd);
  padFilter.frequency.exponentialRampToValueAtTime(3200, peak);
  padFilter.frequency.exponentialRampToValueAtTime(1100, duration);
  const padGain = ctx.createGain();
  padGain.gain.setValueAtTime(0.05, 0);
  padGain.gain.linearRampToValueAtTime(0.085, T.yearEnd);
  padGain.gain.linearRampToValueAtTime(0.13, peak);
  padGain.gain.linearRampToValueAtTime(0.09, duration);
  padFilter.connect(padGain).connect(bus);
  const chords = [
    { t: 0, notes: [45, 52, 57, 60, 64, 71] },          // Am(add9)
    { t: 8, notes: [41, 48, 57, 60, 65, 67] },          // Fmaj9
    { t: 14, notes: [43, 50, 59, 62, 67, 69] },         // G(add9)
    { t: T.goalEnd + 0.6, notes: [45, 52, 57, 64, 71, 76] }, // Am, abierto
  ];
  chords.forEach((ch, ci) => {
    const end = ci + 1 < chords.length ? chords[ci + 1].t : duration;
    for (const n of ch.notes) {
      for (const det of [-7, 6]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth'; o.frequency.value = NOTE(n); o.detune.value = det;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, Math.max(0, ch.t - 1.2));
        g.gain.linearRampToValueAtTime(0.16, ch.t + 1.4);
        g.gain.setValueAtTime(0.16, Math.max(ch.t + 1.4, end - 1.2));
        g.gain.linearRampToValueAtTime(0, end + 1.4);
        o.connect(g).connect(padFilter);
        o.start(Math.max(0, ch.t - 1.2)); o.stop(Math.min(duration, end + 1.5));
      }
    }
  });

  // --- Sub grave ---
  const sub = ctx.createOscillator();
  sub.type = 'sine'; sub.frequency.setValueAtTime(55, 0);
  sub.frequency.setValueAtTime(43.65, 8); sub.frequency.setValueAtTime(49, 14); sub.frequency.setValueAtTime(55, T.goalEnd + 0.6);
  const subG = ctx.createGain();
  subG.gain.setValueAtTime(0, 0);
  subG.gain.linearRampToValueAtTime(0.16, 4);
  subG.gain.linearRampToValueAtTime(0.3, peak);
  subG.gain.linearRampToValueAtTime(0.18, duration);
  sub.connect(subG).connect(master);
  sub.start(0); sub.stop(duration);

  // --- Pulso: arpegio suave que gana presencia ---
  const bpm = 104, step = 60 / bpm / 2;
  const scale = [69, 72, 76, 79, 81, 84, 76, 72];
  const delay = ctx.createDelay(1); delay.delayTime.value = step * 1.5;
  const fb = ctx.createGain(); fb.gain.value = 0.36;
  delay.connect(fb).connect(delay);
  delay.connect(bus);
  let k = 0;
  for (let t = T.introEnd; t < duration - 2.2; t += step, k++) {
    if (k % 8 === 3 || k % 8 === 6) continue;
    const level = 0.018 + 0.05 * Math.min(1, (t - T.introEnd) / (peak - T.introEnd));
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = NOTE(scale[(k * 3) % scale.length] - (t > 8 && t < 14 ? 4 : t >= 14 && t < T.goalEnd + 0.6 ? 2 : 0));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.32);
    o.connect(g); g.connect(bus); g.connect(delay);
    o.start(t); o.stop(t + 0.35);
  }

  // --- Subida de ruido y llegada a la esfera ---
  const noise = noiseBuffer(ctx, 6);
  const riser = ctx.createBufferSource(); riser.buffer = noise;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
  bp.frequency.setValueAtTime(300, T.yearEnd);
  bp.frequency.exponentialRampToValueAtTime(5000, peak);
  const rg = ctx.createGain();
  rg.gain.setValueAtTime(0, T.yearEnd);
  rg.gain.linearRampToValueAtTime(0.085, peak - 0.1);
  rg.gain.linearRampToValueAtTime(0, peak + 0.15);
  riser.connect(bp).connect(rg).connect(bus);
  riser.start(T.yearEnd); riser.stop(peak + 0.3);

  const boom = (t, f0, level, len) => {
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f0 / 2.2, t + len);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0005, t + len);
    o.connect(g).connect(bus);
    o.start(t); o.stop(t + len + 0.05);
  };
  const bell = (t, n, level, len) => {
    for (const [mul, lv] of [[1, 1], [2.01, 0.35], [3.02, 0.12]]) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = NOTE(n) * mul;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(level * lv, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0004, t + len);
      o.connect(g).connect(bus);
      o.start(t); o.stop(t + len + 0.05);
    }
  };
  boom(peak, 95, 0.5, 1.4);
  bell(peak, 81, 0.07, 3.0);
  bell(T.finalDrawEnd, 88, 0.05, 2.0);

  // --- Golpe sutil en cada hito ---
  for (const t of hitTimes) {
    if (t <= 0 || t >= duration - 0.5) continue;
    boom(t, 78, 0.3, 0.55);
    bell(t, 76, 0.045, 1.5);
  }

  return ctx.startRendering();
}
