// Texto en pantalla (canvas 2D sobre el render 3D). Todo dentro de la zona segura de Reels.

import { W, H, T, MONTHS, counters, monthAt, fmtInt } from './plan.js';
import { clamp, smoothstep } from './geo.js';

const AMBER = '#F0A040';
const FONT = 'Inter, "Helvetica Neue", Arial, sans-serif';
// Zona segura (9:16): sin texto en el 14 % superior, el 22 % inferior ni en la columna de iconos.
export const SAFE = { left: 76, right: 940, top: 290, bottom: 1500 };

export async function loadFonts() {
  await Promise.all([200, 300, 400].map((w) => document.fonts.load(`${w} 64px Inter`, '0123456789 km')));
}

function gradients(ctx) {
  let g = ctx.createLinearGradient(0, 0, 0, 480);
  g.addColorStop(0, 'rgba(5,8,10,0.7)');
  g.addColorStop(0.35, 'rgba(5,8,10,0.4)');
  g.addColorStop(0.7, 'rgba(5,8,10,0.12)');
  g.addColorStop(1, 'rgba(5,8,10,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, 480);
  g = ctx.createLinearGradient(0, 980, 0, H);
  g.addColorStop(0, 'rgba(5,8,10,0)');
  g.addColorStop(0.38, 'rgba(5,8,10,0.72)');
  g.addColorStop(1, 'rgba(5,8,10,0.97)');
  ctx.fillStyle = g; ctx.fillRect(0, 980, W, H - 980);
}

/** Dígitos con ancho fijo para que el contador no "baile" al subir. */
function drawTabular(ctx, text, x, y) {
  let dw = 0;
  for (const d of '0123456789') dw = Math.max(dw, ctx.measureText(d).width);
  ctx.textAlign = 'center';
  let cx = x;
  for (const ch of text) {
    const w = /\d/.test(ch) ? dw : ctx.measureText(ch).width;
    ctx.fillText(ch, cx + w / 2, y);
    cx += w;
  }
  ctx.textAlign = 'left';
  return cx;
}

export function drawHUD(ctx, plan, t) {
  gradients(ctx);
  const c = counters(plan, t);
  const appear = smoothstep(0.2, 1.3, t);
  ctx.save();
  ctx.globalAlpha = appear;
  ctx.textBaseline = 'alphabetic';

  // Contador de kilómetros
  const baseY = 1318;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `200 196px ${FONT}`;
  const endX = drawTabular(ctx, fmtInt(c.km), SAFE.left - 8, baseY);
  ctx.font = `300 54px ${FONT}`;
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.fillText('km', endX + 16, baseY);

  // Mes en curso (derecha), con fundido al cambiar
  const m = monthAt(plan, t);
  let since = 1;
  if (t < T.yearEnd) since = clamp((t - plan.monthStart[m]) / 0.3, 0, 1);
  ctx.font = `300 44px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.57 * since})`;
  try { ctx.letterSpacing = '5px'; } catch { /* navegadores antiguos */ }
  ctx.fillText(MONTHS[m].toUpperCase(), SAFE.right + 5, baseY);
  try { ctx.letterSpacing = '0px'; } catch { /* idem */ }
  ctx.textAlign = 'left';

  // Línea de progreso hacia la meta
  const lineY = 1378, x0 = SAFE.left, x1 = SAFE.right;
  ctx.fillStyle = 'rgba(255,255,255,0.2)';
  ctx.fillRect(x0, lineY, x1 - x0, 2);
  if (plan.goal.km > 0) {
    const ratio = clamp(c.km / plan.goal.km, 0, 1);
    const pulse = ratio >= 1 ? 0.5 + 0.5 * Math.sin((t - T.yearEnd) * 5) * (1 - smoothstep(T.yearEnd, T.goalEnd, t)) : 0;
    const fx = x0 + (x1 - x0) * ratio;
    ctx.save();
    ctx.shadowColor = AMBER;
    ctx.shadowBlur = 14 + 16 * Math.max(0, pulse);
    ctx.fillStyle = AMBER;
    ctx.fillRect(x0, lineY - 1, fx - x0, 4);
    if (ratio > 0 && ratio < 1) { ctx.beginPath(); ctx.arc(fx, lineY + 1, 5, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
  }

  // Tres datos acumulados
  const statY = 1446;
  const stats = [
    [fmtInt(c.runs), c.runs === 1 ? 'carrera' : 'carreras'],
    [fmtInt(Math.floor(c.hours + 1e-6)), 'horas'],
    ['+' + fmtInt(c.gain), 'm'],
  ];
  const colW = (x1 - x0) / 3;
  stats.forEach(([n, label], i) => {
    const x = x0 + colW * i;
    ctx.font = `300 42px ${FONT}`;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(n, x, statY);
    const w = ctx.measureText(n).width;
    ctx.font = `300 32px ${FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.fillText(label, x + w + 10, statY);
  });
  ctx.restore();

  // Hitos (arriba a la izquierda)
  for (const card of plan.cards) {
    if (t < card.t0 || t > card.t1) continue;
    const a = smoothstep(card.t0, card.t0 + 0.4, t) * (1 - smoothstep(card.t1 - 0.45, card.t1, t));
    const slide = (1 - smoothstep(card.t0, card.t0 + 0.5, t)) * 18;
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = AMBER;
    ctx.fillRect(SAFE.left, SAFE.top + 4 + slide, 3, 104);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `300 50px ${FONT}`;
    fitText(ctx, card.title, SAFE.left + 26, SAFE.top + 44 + slide, SAFE.right - SAFE.left - 26, 50, 300);
    ctx.fillStyle = AMBER;
    ctx.font = `300 46px ${FONT}`;
    ctx.fillText(card.value, SAFE.left + 26, SAFE.top + 104 + slide);
    ctx.restore();
  }

  // Fundido a negro final
  const out = smoothstep(T.end - 0.6, T.end - 0.03, t);
  if (out > 0) { ctx.fillStyle = `rgba(0,0,0,${out})`; ctx.fillRect(0, 0, W, H); }
}

function fitText(ctx, text, x, y, maxW, size, weight) {
  let s = size;
  while (s > 26 && ctx.measureText(text).width > maxW) { s -= 2; ctx.font = `${weight} ${s}px ${FONT}`; }
  ctx.fillText(text, x, y);
}
